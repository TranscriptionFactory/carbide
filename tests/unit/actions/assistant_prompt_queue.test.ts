// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { RunEvent } from "$lib/features/assistant";
import {
  create_assistant_run_harness,
  settle,
} from "../helpers/assistant_run_harness";
import { with_vault_switching } from "../helpers/assistant_vault_switch";

vi.mock("svelte-sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

type Harness = ReturnType<typeof create_assistant_run_harness>;

const done: RunEvent = { type: "done" };
const text = (value: string): RunEvent => ({ type: "text", text: value });
const failed: RunEvent = { type: "error", message: "backend is gone" };

let cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

function waiting(h: Harness): string[] {
  return h.chat.queued_prompts.map((prompt) => prompt.text);
}

function id_of(h: Harness, prompt_text: string): string {
  const prompt = h.chat.queued_prompts.find((p) => p.text === prompt_text);
  if (!prompt) throw new Error(`${prompt_text} is not queued`);
  return prompt.id;
}

function questions(h: Harness, session_id = h.chat.active_id ?? "") {
  return h
    .transcript(session_id)
    .filter((line) => line.startsWith("user:"))
    .map((line) => line.slice("user:".length));
}

async function with_queue(
  mode: "ask" | "agent" | "edit" = "ask",
  prompts = ["q2", "q3"],
) {
  const h = create_assistant_run_harness();
  h.open_note("a.md", "hello");
  const { ended, session_id } = await h.start_turn("q1", mode);
  for (const prompt of prompts) {
    await h.registry.execute(ACTION_IDS.rag_ask, prompt);
  }
  return { h, ended, session_id };
}

async function finish(h: Harness, index: number) {
  await h.channel(index).emit(text(`a${String(index)}`), done);
  await settle();
}

describe("prompts queued behind a run", () => {
  it("are sent as one turn each, in the order they were typed", async () => {
    const { h, ended } = await with_queue();

    await finish(h, 0);
    expect(questions(h)).toEqual(["q1", "q2"]);
    expect(waiting(h)).toEqual(["q3"]);
    await finish(h, 1);
    await finish(h, 2);
    await ended;

    expect(questions(h)).toEqual(["q1", "q2", "q3"]);
    expect(h.channels).toHaveLength(3);
    expect(waiting(h)).toEqual([]);
  });

  it.each(["ask", "agent", "edit"] as const)(
    "%s: stay in the queue after Stop, and nothing is sent",
    async (mode) => {
      const { h, ended } = await with_queue(mode);

      await h.registry.execute(ACTION_IDS.rag_stop);
      await ended;
      await settle();

      expect(h.channels).toHaveLength(1);
      expect(h.chat.composer_restore).toBeNull();
      expect(waiting(h)).toEqual(["q2", "q3"]);
    },
  );

  it.each(["ask", "agent", "edit"] as const)(
    "%s: stay in the queue after a failure",
    async (mode) => {
      const { h, ended } = await with_queue(mode);

      await h.channel(0).emit(failed);
      await ended;
      await settle();

      expect(h.channels).toHaveLength(1);
      expect(h.chat.composer_restore).toBeNull();
      expect(waiting(h)).toEqual(["q2", "q3"]);
    },
  );

  it("go out one time each when the user sends the queue", async () => {
    const { h, ended } = await with_queue();
    await h.registry.execute(ACTION_IDS.rag_stop);
    await ended;

    const sent = h.registry.execute(ACTION_IDS.rag_send_queued_prompts);
    await settle();
    await h.registry.execute(ACTION_IDS.rag_send_queued_prompts);
    expect(waiting(h)).toEqual(["q3"]);
    await finish(h, 1);
    await finish(h, 2);
    await sent;

    expect(questions(h)).toEqual(["q1", "q2", "q3"]);
    expect(h.channels).toHaveLength(3);
  });

  it("follow the next question after a Stop", async () => {
    const { h, ended } = await with_queue("ask", ["q2"]);
    await h.registry.execute(ACTION_IDS.rag_stop);
    await ended;

    const next = h.registry.execute(ACTION_IDS.rag_ask, "instead");
    await settle();
    await finish(h, 1);
    await finish(h, 2);
    await next;

    expect(questions(h)).toEqual(["q1", "instead", "q2"]);
  });

  it("do not go out when Stop comes while an agent turn finishes", async () => {
    const h = create_assistant_run_harness();
    let end_refresh!: () => void;
    const refresh = new Promise<void>((resolve) => {
      end_refresh = resolve;
    });
    h.registry.register({
      id: ACTION_IDS.folder_refresh_tree,
      label: "refresh",
      execute: () => refresh,
    });
    const { ended } = await h.start_turn("q1", "agent");
    await h.registry.execute(ACTION_IDS.rag_ask, "q2");
    await h.channel(0).emit(
      {
        type: "tool_start",
        id: "t",
        name: "bash",
        input_summary: "ls",
        paths: [],
        mutating: false,
        kind: "execute",
        locations: [],
      },
      {
        type: "tool_end",
        id: "t",
        name: "bash",
        ok: true,
        paths: [],
        mutating: false,
      },
      done,
    );

    expect(waiting(h)).toEqual(["q2"]);
    await h.registry.execute(ACTION_IDS.rag_stop);
    end_refresh();
    await ended;
    await settle();

    expect(h.channels).toHaveLength(1);
    expect(waiting(h)).toEqual(["q2"]);
  });

  it("stay when the queued prompt itself cannot start", async () => {
    const { h, ended } = await with_queue("agent");
    h.create_checkpoint.mockImplementation(() =>
      Promise.resolve({ status: "failed" }),
    );
    h.stores.git.pull_in_progress = "merge";

    await finish(h, 0);
    await ended;

    expect(h.channels).toHaveLength(1);
    expect(h.chat.composer_restore).toBe("q2");
    expect(waiting(h)).toEqual(["q3"]);
  });
});

describe("one queued prompt", () => {
  it("is not sent after the user removes it", async () => {
    const { h, ended } = await with_queue();

    await h.registry.execute(
      ACTION_IDS.rag_remove_queued_prompt,
      id_of(h, "q2"),
    );
    await finish(h, 0);
    await finish(h, 1);
    await ended;

    expect(questions(h)).toEqual(["q1", "q3"]);
  });

  it("goes to the composer above the draft when the user edits it", async () => {
    const { h, ended } = await with_queue();

    await h.registry.execute(ACTION_IDS.rag_edit_queued_prompt, id_of(h, "q2"));
    expect(h.chat.composer_restore).toBe("q2");
    expect(waiting(h)).toEqual(["q3"]);
    await h.registry.execute(ACTION_IDS.rag_edit_queued_prompt, "unknown");
    expect(h.chat.composer_restore).toBe("q2");

    h.kernel.stop_all();
    await ended;
  });
});

describe("the queue of a chat", () => {
  it("waits in its chat when the user leaves it, and goes out there", async () => {
    const { h, ended, session_id } = await with_queue();
    const other = h.other_chat();
    await h.registry.execute(ACTION_IDS.rag_switch_session, other);

    await finish(h, 0);
    await ended;
    expect(waiting(h)).toEqual([]);
    await h.registry.execute(ACTION_IDS.rag_send_queued_prompts);
    expect(h.channels).toHaveLength(1);

    await h.registry.execute(ACTION_IDS.rag_switch_session, session_id);
    expect(waiting(h)).toEqual(["q2", "q3"]);
    const sent = h.registry.execute(ACTION_IDS.rag_send_queued_prompts);
    await settle();
    await finish(h, 1);
    await finish(h, 2);
    await sent;
    expect(questions(h, session_id)).toEqual(["q1", "q2", "q3"]);
    expect(questions(h, other)).toEqual(["hi"]);
  });

  it("goes with the session that the first question creates", async () => {
    let open_gate!: () => void;
    const h = create_assistant_run_harness({
      probe_gate: new Promise<void>((resolve) => {
        open_gate = resolve;
      }),
    });
    const { ended } = await h.start_turn("q1");
    await h.registry.execute(ACTION_IDS.rag_ask, "q2");
    expect(h.chat.active_id).toBeNull();
    open_gate();
    await settle();
    expect(h.chat.active_id).not.toBeNull();
    expect(waiting(h)).toEqual(["q2"]);

    h.chat.start_new_session();
    expect(waiting(h)).toEqual([]);
    h.kernel.stop_all();
    await ended;
  });

  it("does not go to a fork", async () => {
    const { h, ended } = await with_queue();

    h.chat.fork_session(h.chat.messages[0]?.id ?? "");

    expect(waiting(h)).toEqual([]);
    h.kernel.stop_all();
    await ended;
  });

  it("goes to the draft of the new chat when its chat is deleted", async () => {
    const { h, ended, session_id } = await with_queue();

    await h.registry.execute(ACTION_IDS.rag_delete_session, session_id);
    await ended;

    expect(h.chat.draft).toBe("q2\nq3");
    expect(waiting(h)).toEqual([]);
  });

  it("keeps its rows over a vault change, and sends nothing by itself", async () => {
    const h = create_assistant_run_harness();
    const vaults = await with_vault_switching(h);
    cleanups.push(vaults.stop_reactor);
    const { ended, session_id } = await h.start_turn("q1");
    await h.channel(0).emit(text("partial"));
    await h.registry.execute(ACTION_IDS.rag_ask, "q2");
    await h.registry.execute(ACTION_IDS.rag_ask, "q3");

    await vaults.switch_vault("vault-b");
    await ended;
    expect(waiting(h)).toEqual([]);
    await h.registry.execute(ACTION_IDS.rag_send_queued_prompts);
    await vaults.switch_vault("vault-a");
    await h.registry.execute(ACTION_IDS.rag_switch_session, session_id);
    await settle();

    expect(waiting(h)).toEqual(["q2", "q3"]);
    expect(h.channels).toHaveLength(1);
  });
});
