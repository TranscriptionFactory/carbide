import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { chat_op_key } from "$lib/features/assistant/domain/chat_op_key";
import { format_edit_block } from "$lib/features/assistant/domain/edit_blocks";
import type { RunEvent } from "$lib/features/assistant";
import type { VaultId } from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";
import {
  create_assistant_run_harness,
  settle,
} from "../helpers/assistant_run_harness";

vi.mock("$lib/shared/a11y/live_announcer.svelte", () => ({
  announce: vi.fn(),
}));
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
type Mode = "ask" | "agent" | "edit";

const text = (value: string): RunEvent => ({ type: "text", text: value });
const done: RunEvent = { type: "done" };
const failed: RunEvent = { type: "error", message: "500" };
const greeting_edit = text(format_edit_block("hello", "goodbye"));
const ran_a_tool: RunEvent[] = [
  {
    type: "tool_start",
    id: "t1",
    name: "read_note",
    kind: "read",
    input_summary: "{}",
    paths: [],
    mutating: false,
    locations: [],
  },
  {
    type: "tool_end",
    id: "t1",
    name: "read_note",
    ok: true,
    paths: [],
    mutating: false,
  },
];

const stop_actions = [ACTION_IDS.rag_stop, ACTION_IDS.rag_agent_abort];

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => (resolve = r));
  return { promise, resolve };
}

function harness_with_note(
  options?: Parameters<typeof create_assistant_run_harness>[0],
) {
  const h = create_assistant_run_harness(options);
  h.open_note("greeting.md", "hello world");
  return h;
}

function gate_checkpoint(h: Harness) {
  const gate = deferred();
  h.create_checkpoint.mockImplementation(async () => {
    await gate.promise;
    return { status: "no_repo" };
  });
  return gate;
}

function is_busy(h: Harness): boolean {
  return (
    h.stores.op.is_pending(chat_op_key(h.chat.active_id)) ||
    h.chat.is_loading ||
    h.chat.streaming_id !== null
  );
}

function run_kinds(h: Harness): string[] {
  return h.runs.all.map((run) => run.kind);
}

async function run_to_end(
  h: Harness,
  prompt: string,
  mode: Mode,
  ...events: RunEvent[]
) {
  const { ended, session_id } = await h.start_turn(prompt, mode);
  await h.channel(h.channels.length - 1).emit(...events);
  await ended;
  return session_id;
}

function last_message_id(h: Harness): string {
  return h.chat.messages.at(-1)?.id ?? "";
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Stop", () => {
  describe.each(stop_actions)("through %s", (stop) => {
    it.each(["ask", "agent", "edit"] as const)(
      "ends a live %s run",
      async (mode) => {
        const h = harness_with_note();
        const { ended, session_id } = await h.start_turn("go", mode);
        await h.channel(0).emit(greeting_edit);

        await h.registry.execute(stop);
        await ended;

        expect(h.channel(0).request.signal?.aborted).toBe(true);
        expect(is_busy(h)).toBe(false);
        expect(h.chat.error).toBeNull();
        expect(h.proposals.proposals).toEqual([]);
        expect(h.saves().at(-1)).toMatchObject({
          vault_id: "vault-a",
          id: session_id,
        });
      },
    );

    it.each([
      ["ask", "agent"],
      ["agent", "ask"],
      ["edit", "agent"],
    ] as const)(
      "ends a live %s run after a click on the %s segment",
      async (mode, clicked) => {
        const h = harness_with_note();
        const { ended } = await h.start_turn("go", mode);
        await h.registry.execute(ACTION_IDS.rag_set_mode, clicked);

        await h.registry.execute(stop);
        await ended;

        expect(h.channel(0).request.signal?.aborted).toBe(true);
        expect(is_busy(h)).toBe(false);
      },
    );
  });

  it("while the vault is searched ends the turn with no answer", async () => {
    const search = deferred();
    const h = harness_with_note({ retrieval_gate: search.promise });
    const { ended, session_id } = await h.start_turn("q1");
    await h.registry.execute(ACTION_IDS.rag_ask, "q2");

    await h.registry.execute(ACTION_IDS.rag_stop);
    search.resolve();
    await settle();

    expect(h.channels).toHaveLength(0);
    await ended;
    expect(is_busy(h)).toBe(false);
    expect(h.transcript(session_id)).toEqual(["user:q1"]);
    expect(h.saves().at(-1)?.transcript).toEqual(["user:q1"]);
    expect(h.chat.queued_prompts.map((p) => p.text)).toEqual(["q2"]);
  });

  it("while the checkpoint is made keeps the agent from starting", async () => {
    const h = create_assistant_run_harness();
    const checkpoint = gate_checkpoint(h);
    const { ended, session_id } = await h.start_turn("job", "agent");

    await h.registry.execute(ACTION_IDS.rag_agent_abort);
    checkpoint.resolve();
    await settle();

    expect(h.channels).toHaveLength(0);
    await ended;
    expect(is_busy(h)).toBe(false);
    expect(h.transcript(session_id)).toEqual(["user:job"]);
  });

  it("shows a stopping state from the click to the end of the turn", async () => {
    const search = deferred();
    const h = create_assistant_run_harness({ retrieval_gate: search.promise });
    const { ended } = await h.start_turn("q1");
    expect(h.chat.is_stopping).toBe(false);

    await h.registry.execute(ACTION_IDS.rag_stop);
    expect(h.chat.is_stopping).toBe(true);

    search.resolve();
    await ended;
    expect(h.chat.is_stopping).toBe(false);
  });

  it("with no turn in flight does not stop the next one", async () => {
    const h = create_assistant_run_harness();
    await run_to_end(h, "q1", "ask", text("a1"), done);
    await h.registry.execute(ACTION_IDS.rag_stop);
    expect(h.chat.is_stopping).toBe(false);

    await run_to_end(h, "q2", "ask", text("a2"), done);

    expect(h.transcript(h.chat.active_id ?? "").at(-1)).toBe("assistant:a2");
  });

  it("does not carry over to the turn that follows a stopped one", async () => {
    const h = create_assistant_run_harness();
    const { ended } = await h.start_turn("q1");
    await h.registry.execute(ACTION_IDS.rag_stop);
    await ended;

    await run_to_end(h, "q2", "ask", text("a2"), done);

    expect(h.channel(1).request.signal?.aborted).toBe(false);
    expect(h.transcript(h.chat.active_id ?? "").at(-1)).toBe("assistant:a2");
  });

  it("records on the partial answer that the user stopped it", async () => {
    const h = create_assistant_run_harness();
    const { ended } = await h.start_turn("q1");
    await h.channel(0).emit(text("half"));
    await h.registry.execute(ACTION_IDS.rag_stop);
    await ended;

    expect(h.chat.messages.at(-1)).toMatchObject({
      content: "half",
      stopped: true,
    });
  });

  it("leaves a run in another chat alone", async () => {
    const h = harness_with_note();
    const first = await h.start_turn("edit it", "edit");
    await h.registry.execute(ACTION_IDS.rag_new_chat);
    const second = await h.start_turn("q", "ask");

    await h.registry.execute(ACTION_IDS.rag_stop);
    await second.ended;
    expect(h.channel(0).request.signal?.aborted).toBe(false);

    await h.channel(0).emit(greeting_edit, done);
    await first.ended;
    expect(h.proposals.proposals).toHaveLength(1);
  });

  it("deleting the chat stops its edit run", async () => {
    const h = harness_with_note();
    const { ended, session_id } = await h.start_turn("edit it", "edit");

    await h.registry.execute(ACTION_IDS.rag_delete_session, session_id);
    await ended;

    expect(h.channel(0).request.signal?.aborted).toBe(true);
    expect(h.saves()).toEqual([]);
  });
});

describe("Auto-approve", () => {
  it.each([true, false])("saves the switch to %s", async (enabled) => {
    const h = create_assistant_run_harness();
    h.chat.set_auto_approve(!enabled);
    const session_id = await run_to_end(h, "job", "agent", text("ok"), done);
    h.save_session.mockClear();

    await h.registry.execute(ACTION_IDS.assistant_set_auto_approve, enabled);

    expect(h.save_session).toHaveBeenCalledTimes(1);
    expect(h.save_session.mock.calls[0]).toMatchObject([
      "vault-a",
      { id: session_id, auto_approve: enabled },
    ]);
  });

  it("saves nothing before the chat has a session", async () => {
    const h = create_assistant_run_harness();
    await h.registry.execute(ACTION_IDS.assistant_set_auto_approve, true);
    expect(h.saves()).toEqual([]);
  });

  it("saves into the vault of the chat while the next vault still loads", async () => {
    const h = create_assistant_run_harness();
    await run_to_end(h, "job", "agent", text("ok"), done);
    h.save_session.mockClear();
    h.vault.set_vault(
      create_test_vault({
        id: "vault-b" as VaultId,
        path: "/test/vault-b" as never,
      }),
    );

    await h.registry.execute(ACTION_IDS.assistant_set_auto_approve, false);

    expect(h.saves().map((save) => save.vault_id)).toEqual(["vault-a"]);
  });

  it("turned off while the checkpoint is made is off for the run", async () => {
    const h = create_assistant_run_harness();
    h.chat.set_auto_approve(true);
    const checkpoint = gate_checkpoint(h);
    const { ended } = await h.start_turn("job", "agent");

    await h.registry.execute(ACTION_IDS.assistant_set_auto_approve, false);
    checkpoint.resolve();
    await settle();
    await h.channel(0).emit(done);
    await ended;

    expect(h.channel(0).request.request).toMatchObject({ auto_approve: false });
  });

  it("saves a change of the mode", async () => {
    const h = create_assistant_run_harness();
    await run_to_end(h, "q", "ask", text("a"), done);
    h.save_session.mockClear();

    await h.registry.execute(ACTION_IDS.rag_set_mode, "agent");

    expect(h.save_session.mock.calls[0]?.[1]).toMatchObject({ mode: "agent" });
  });
});

describe("a prompt typed while an edit runs", () => {
  async function edit_with_a_waiting_prompt() {
    const h = harness_with_note();
    const { ended, session_id } = await h.start_turn("greet", "edit");
    await h.registry.execute(ACTION_IDS.rag_ask, "and then?");
    expect(h.chat.queued_prompts[0]?.text).toBe("and then?");
    return { h, ended, session_id };
  }

  it("is sent when the edit completes", async () => {
    const { h, ended, session_id } = await edit_with_a_waiting_prompt();
    await h.channel(0).emit(greeting_edit, done);
    await settle();
    await h.channel(1).emit(text("answer"), done);
    await ended;

    expect(run_kinds(h)).toEqual(["note", "chat"]);
    expect(h.transcript(session_id).slice(-2)).toEqual([
      "user:and then?",
      "assistant:answer",
    ]);
    expect(h.chat.queued_prompts).toEqual([]);
    expect(h.chat.composer_restore).toBeNull();
  });

  it("stays in the queue when the edit fails", async () => {
    const { h, ended } = await edit_with_a_waiting_prompt();
    await h.channel(0).emit(failed);
    await ended;

    expect(h.channels).toHaveLength(1);
    expect(h.chat.queued_prompts.map((p) => p.text)).toEqual(["and then?"]);
    expect(h.chat.composer_restore).toBeNull();
  });

  it("stays in the queue when the edit is stopped", async () => {
    const { h, ended } = await edit_with_a_waiting_prompt();
    await h.registry.execute(ACTION_IDS.rag_stop);
    await ended;

    expect(h.channels).toHaveLength(1);
    expect(h.chat.queued_prompts.map((p) => p.text)).toEqual(["and then?"]);
    expect(h.chat.composer_restore).toBeNull();
  });

  it("waits in its own chat when the user left it", async () => {
    const { h, ended, session_id } = await edit_with_a_waiting_prompt();
    h.chat.switch_session(h.other_chat());
    await h.channel(0).emit(greeting_edit, done);
    await ended;

    expect(h.channels).toHaveLength(1);
    h.chat.switch_session(session_id);
    expect(h.chat.queued_prompts.map((p) => p.text)).toEqual(["and then?"]);
  });
});

describe("the end of an edit turn", () => {
  it.each([
    ["proposes a change", [greeting_edit, done], "Proposed 1 change"],
    ["proposes nothing", [text("It is fine."), done], "No changes"],
    ["returns nothing", [done], "returned nothing"],
  ])("saves the exchange when it %s", async (_case, events, reply) => {
    const h = harness_with_note();
    const session_id = await run_to_end(h, "greet", "edit", ...events);

    expect(h.saves()).toHaveLength(1);
    expect(h.saves()[0]).toMatchObject({ vault_id: "vault-a", id: session_id });
    expect(h.saves()[0]?.transcript).toEqual([
      "user:greet",
      expect.stringContaining(reply),
    ]);
  });

  it("saves the request when the edit fails", async () => {
    const h = harness_with_note();
    await run_to_end(h, "greet", "edit", failed);

    expect(h.saves().map((save) => save.transcript)).toEqual([["user:greet"]]);
  });
});

describe("Retry", () => {
  it.each([
    ["ask", "agent", "chat"],
    ["agent", "ask", "agent"],
    ["edit", "ask", "note"],
    ["edit", "agent", "note"],
  ] as const)(
    "of a failed %s turn runs it again with the %s segment selected",
    async (mode, selected, kind) => {
      const h = harness_with_note();
      const session_id = await run_to_end(h, "go", mode, failed);
      await h.registry.execute(ACTION_IDS.rag_set_mode, selected);

      const retried = h.registry.execute(ACTION_IDS.rag_retry);
      await settle();
      await h.channel(1).emit(greeting_edit, done);
      await retried;

      expect(run_kinds(h)).toEqual([kind, kind]);
      expect(h.chat.error).toBeNull();
      const roles = h.sessions.get(session_id)?.messages.map((m) => m.role);
      expect(roles).toEqual(["user", "assistant"]);
    },
  );

  it("sends a prompt that waited for the retried edit", async () => {
    const h = harness_with_note();
    await run_to_end(h, "greet", "edit", failed);
    const retried = h.registry.execute(ACTION_IDS.rag_retry);
    await settle();
    await h.registry.execute(ACTION_IDS.rag_ask, "next");
    await h.channel(1).emit(greeting_edit, done);
    await settle();
    await h.channel(2).emit(text("answer"), done);
    await retried;

    expect(run_kinds(h)).toEqual(["note", "note", "chat"]);
  });

  it("of an edit never moves to the note that is open now", async () => {
    const h = harness_with_note();
    await run_to_end(h, "greet", "edit", failed);
    h.open_note("other.md", "hello other");

    await h.registry.execute(ACTION_IDS.rag_retry);

    expect(h.channels).toHaveLength(1);
    expect(h.transcript(h.chat.active_id ?? "")).toEqual(["user:greet"]);
    expect(h.chat.composer_restore).toBeNull();
    expect(is_busy(h)).toBe(false);
  });
});

describe("Regenerate", () => {
  it.each([
    ["ask", "agent", "chat"],
    ["agent", "ask", "agent"],
    ["edit", "ask", "note"],
  ] as const)(
    "of a %s reply runs that kind again with the %s segment selected",
    async (mode, selected, kind) => {
      const h = harness_with_note();
      await run_to_end(h, "go", mode, greeting_edit, done);
      await h.registry.execute(ACTION_IDS.rag_set_mode, selected);

      const again = h.registry.execute(
        ACTION_IDS.rag_regenerate,
        last_message_id(h),
      );
      await settle();
      await h.channel(1).emit(greeting_edit, done);
      await again;

      expect(run_kinds(h)).toEqual([kind, kind]);
      expect(h.chat.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    },
  );

  it("of an earlier reply removes nothing and runs nothing", async () => {
    const h = create_assistant_run_harness();
    const session_id = await run_to_end(h, "q1", "agent", text("a1"), done);
    const first_reply = last_message_id(h);
    await run_to_end(h, "q2", "agent", text("a2"), done);

    await h.registry.execute(ACTION_IDS.rag_regenerate, first_reply);

    expect(h.channels).toHaveLength(2);
    expect(h.transcript(session_id)).toEqual([
      "user:q1",
      "assistant:a1",
      "user:q2",
      "assistant:a2",
    ]);
  });

  it("of an agent reply that ran tools keeps their record", async () => {
    const h = create_assistant_run_harness();
    const session_id = await run_to_end(
      h,
      "job",
      "agent",
      ...ran_a_tool,
      text("a1"),
      done,
    );

    const again = h.registry.execute(
      ACTION_IDS.rag_regenerate,
      last_message_id(h),
    );
    await settle();
    await h.channel(1).emit(text("a2"), done);
    await again;

    expect(h.transcript(session_id)).toEqual([
      "user:job",
      "assistant:a1",
      "assistant:a2",
    ]);
  });

  it("of an edit keeps the reply when its note is not open", async () => {
    const h = harness_with_note();
    const session_id = await run_to_end(
      h,
      "greet",
      "edit",
      greeting_edit,
      done,
    );
    const before = h.transcript(session_id);
    h.open_note("other.md", "hello other");

    await h.registry.execute(ACTION_IDS.rag_regenerate, last_message_id(h));

    expect(h.channels).toHaveLength(1);
    expect(h.transcript(session_id)).toEqual(before);
  });

  it("asks the vault for a chat saved before turns had a kind", async () => {
    const h = create_assistant_run_harness();
    const session_id = h.other_chat();
    h.sessions.append_message(session_id, {
      id: "old-reply",
      role: "assistant",
      content: "old",
      citations: [],
    });
    h.chat.switch_session(session_id);

    const again = h.registry.execute(ACTION_IDS.rag_regenerate, "old-reply");
    await settle();
    await h.channel(0).emit(text("new"), done);
    await again;

    expect(run_kinds(h)).toEqual(["chat"]);
    expect(h.transcript(session_id)).toEqual(["user:hi", "assistant:new"]);
  });
});
