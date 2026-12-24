import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { chat_op_key } from "$lib/features/assistant/domain/chat_op_key";
import type { RunEvent } from "$lib/features/assistant";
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

const answer: RunEvent[] = [{ type: "text", text: "a1" }, { type: "done" }];

function leave_pull_unfinished(h: Harness) {
  h.create_checkpoint.mockImplementation(() => {
    h.stores.git.pull_in_progress = "merge";
    return Promise.resolve({ status: "failed" });
  });
}

function is_idle(h: Harness): boolean {
  return (
    !h.stores.op.is_pending(chat_op_key(h.chat.active_id)) &&
    !h.chat.is_loading &&
    h.chat.streaming_id === null
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("an agent turn while a pull is not finished", () => {
  it("does not start, says why and gives the question back", async () => {
    const h = create_assistant_run_harness();
    leave_pull_unfinished(h);

    const { ended, session_id } = await h.start_turn("tidy up", "agent");
    await settle();

    expect(h.channels).toHaveLength(0);
    await ended;
    expect(
      vi.mocked(toast.error).mock.calls.map(([message]) => message),
    ).toEqual([expect.stringContaining("Finish or cancel the pull first")]);
    expect(h.chat.composer_restore).toBe("tidy up");
    expect(h.transcript(session_id)).toEqual([]);
    expect(is_idle(h)).toBe(true);
  });

  it("keeps the earlier turns of the chat", async () => {
    const h = create_assistant_run_harness();
    const first = await h.start_turn("q1", "agent");
    await h.channel(0).emit(...answer);
    await first.ended;
    leave_pull_unfinished(h);

    const second = await h.start_turn("q2", "agent");
    await settle();

    expect(h.channels).toHaveLength(1);
    await second.ended;
    expect(h.transcript(second.session_id)).toEqual([
      "user:q1",
      "assistant:a1",
    ]);
    expect(h.saves().at(-1)?.transcript).toEqual(["user:q1", "assistant:a1"]);
  });

  it.each([ACTION_IDS.rag_retry, ACTION_IDS.rag_regenerate])(
    "keeps the reply that %s would replace",
    async (action) => {
      const h = create_assistant_run_harness();
      const { ended, session_id } = await h.start_turn("q1", "agent");
      await h.channel(0).emit(...answer);
      await ended;
      leave_pull_unfinished(h);

      const rerun = h.registry.execute(action, h.chat.last_reply_id);
      await settle();

      expect(h.channels).toHaveLength(1);
      await rerun;
      expect(h.transcript(session_id)).toEqual(["user:q1", "assistant:a1"]);
      expect(h.chat.composer_restore).toBeNull();
      expect(is_idle(h)).toBe(true);
    },
  );

  it("keeps a prompt that waited for the turn and does not send it", async () => {
    const h = create_assistant_run_harness();
    let fail!: () => void;
    const gate = new Promise<void>((resolve) => (fail = resolve));
    h.create_checkpoint.mockImplementation(async () => {
      await gate;
      h.stores.git.pull_in_progress = "rebase";
      return { status: "failed" };
    });
    const { ended } = await h.start_turn("q1", "agent");
    await h.registry.execute(ACTION_IDS.rag_ask, "q2");

    fail();
    await settle();

    expect(h.channels).toHaveLength(0);
    await ended;
    expect(h.chat.composer_restore).toBe("q1");
    expect(h.chat.queued_prompts.map((p) => p.text)).toEqual(["q2"]);
  });

  it("starts once the pull is finished", async () => {
    const h = create_assistant_run_harness();
    leave_pull_unfinished(h);
    const refused = await h.start_turn("tidy up", "agent");
    await settle();
    expect(h.channels).toHaveLength(0);
    await refused.ended;
    h.stores.git.pull_in_progress = null;
    h.create_checkpoint.mockResolvedValue({ status: "no_repo" });

    const { ended, session_id } = await h.start_turn("tidy up", "agent");
    await h.channel(0).emit(...answer);
    await ended;

    expect(session_id).toBe(refused.session_id);
    expect(h.transcript(session_id)).toEqual(["user:tidy up", "assistant:a1"]);
  });
});

describe("an agent turn whose checkpoint fails for another reason", () => {
  it("runs", async () => {
    const h = create_assistant_run_harness();
    h.create_checkpoint.mockResolvedValue({ status: "failed" });

    const { ended, session_id } = await h.start_turn("tidy up", "agent");
    await h.channel(0).emit(...answer);
    await ended;

    expect(h.transcript(session_id)).toEqual(["user:tidy up", "assistant:a1"]);
  });
});
