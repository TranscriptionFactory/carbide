// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type {
  AssistantChatStore,
  RunEvent,
  TransportRequest,
} from "$lib/features/assistant";
import { AsyncQueue } from "$lib/shared/utils/async_queue";
import {
  create_assistant_run_harness,
  settle,
} from "../helpers/assistant_run_harness";
import { with_vault_switching } from "../helpers/assistant_vault_switch";
import { require_fixture } from "../helpers/require_fixture";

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

let cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

function composer_text(chat: AssistantChatStore): string {
  return [chat.composer_restore, chat.draft].filter(Boolean).join("\n");
}

// A stopped run ends only when the backend confirms it, which can take seconds.
function slow_stop_transport() {
  const runs: { request: TransportRequest; queue: AsyncQueue<RunEvent> }[] = [];
  return {
    runs,
    transport: {
      stream(request: TransportRequest) {
        const queue = new AsyncQueue<RunEvent>();
        runs.push({ request, queue });
        return queue;
      },
    },
  };
}

async function return_during_the_stop(mode: "ask" | "agent" | "edit") {
  const { runs, transport } = slow_stop_transport();
  const h = create_assistant_run_harness({ transport });
  h.open_note("a.md", "hello");
  const vaults = await with_vault_switching(h);
  cleanups.push(vaults.stop_reactor);
  const { ended, session_id } = await h.start_turn("first", mode);
  expect(runs).toHaveLength(1);

  await vaults.switch_vault("vault-b");
  await vaults.switch_vault("vault-a");
  await h.registry.execute(ACTION_IDS.rag_switch_session, session_id);

  return {
    h,
    vaults,
    runs,
    session_id,
    async old_run_ends() {
      require_fixture(runs[0]).queue.end();
      await ended;
      await settle();
    },
  };
}

function waiting(chat: AssistantChatStore): string[] {
  return chat.queued_prompts.map((prompt) => prompt.text);
}

describe("a prompt sent while the old run of its chat still ends", () => {
  it.each(["ask", "agent", "edit"] as const)(
    "%s: stays in the queue when the run ends",
    async (mode) => {
      const t = await return_during_the_stop(mode);
      await t.h.registry.execute(ACTION_IDS.rag_ask, "go on");
      expect(t.h.chat.queued_prompts[0]?.text).toBe("go on");

      await t.old_run_ends();

      expect(waiting(t.h.chat)).toEqual(["go on"]);
      expect(composer_text(t.h.chat)).toBe("");
      expect(t.runs).toHaveLength(1);
    },
  );

  it.each(["ask", "agent", "edit"] as const)(
    "%s: stays when the old run ends with an error",
    async (mode) => {
      const t = await return_during_the_stop(mode);
      await t.h.registry.execute(ACTION_IDS.rag_ask, "go on");

      require_fixture(t.runs[0]).queue.push({
        type: "error",
        message: "backend is gone",
      });
      await t.old_run_ends();

      expect(waiting(t.h.chat)).toEqual(["go on"]);
      expect(t.h.chat.error).toBeNull();
    },
  );

  it("stays with its chat when another chat is open", async () => {
    const t = await return_during_the_stop("agent");
    await t.h.registry.execute(ACTION_IDS.rag_ask, "go on");
    t.h.chat.switch_session(t.h.other_chat());

    await t.old_run_ends();

    expect(composer_text(t.h.chat)).toBe("");
    expect(waiting(t.h.chat)).toEqual([]);
    t.h.chat.switch_session(t.session_id);
    expect(waiting(t.h.chat)).toEqual(["go on"]);
  });

  it("does not go to another vault", async () => {
    const t = await return_during_the_stop("agent");
    await t.h.registry.execute(ACTION_IDS.rag_ask, "go on");
    await t.vaults.switch_vault("vault-b");

    await t.old_run_ends();

    expect(composer_text(t.h.chat)).toBe("");
    expect(waiting(t.h.chat)).toEqual([]);
    expect(t.runs).toHaveLength(1);
    await t.vaults.switch_vault("vault-a");
    await t.h.registry.execute(ACTION_IDS.rag_switch_session, t.session_id);
    expect(waiting(t.h.chat)).toEqual(["go on"]);
  });

  it("lets the chat run again after the old run ended", async () => {
    const t = await return_during_the_stop("ask");
    await t.old_run_ends();

    void t.h.registry.execute(ACTION_IDS.rag_ask, "go on");
    await settle();

    expect(t.runs).toHaveLength(2);
    expect(t.h.chat.queued_prompts).toEqual([]);
  });
});
