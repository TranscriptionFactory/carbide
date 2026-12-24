import { beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { announce } from "$lib/shared/a11y/live_announcer.svelte";
import {
  create_assistant_run_harness,
  settle,
} from "../helpers/assistant_run_harness";

vi.mock("$lib/shared/a11y/live_announcer.svelte", () => ({
  announce: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
});

const MODES = ["ask", "agent"] as const;

describe.each(MODES)("%s: a reply the user stopped", (mode) => {
  async function stop_the_first_reply(
    stop: (h: ReturnType<typeof create_assistant_run_harness>) => unknown = (
      h,
    ) => h.registry.execute(ACTION_IDS.rag_stop),
  ) {
    const h = create_assistant_run_harness();
    h.session_service.generate_title.mockResolvedValue("A title" as never);
    const { ended, session_id } = await h.start_turn("q1", mode);
    await h.channel(0).emit({ type: "text", text: "half" });
    await stop(h);
    await ended;
    await settle();
    return { h, session_id };
  }

  it("is not announced as ready and starts no title call", async () => {
    const { h, session_id } = await stop_the_first_reply();

    expect(h.sessions.get(session_id)?.messages.at(-1)).toMatchObject({
      content: "half",
      stopped: true,
    });
    expect(announce).not.toHaveBeenCalled();
    expect(h.session_service.generate_title).not.toHaveBeenCalled();
    expect(h.save_session).toHaveBeenCalled();
  });

  it("is not announced when the run list stopped it", async () => {
    const { h } = await stop_the_first_reply((harness) => {
      harness.kernel.stop(harness.runs.all[0]?.id ?? "");
    });

    expect(announce).not.toHaveBeenCalled();
    expect(h.session_service.generate_title).not.toHaveBeenCalled();
  });

  it("keeps a prompt that waited in the queue", async () => {
    const { h } = await stop_the_first_reply(async (harness) => {
      await harness.registry.execute(ACTION_IDS.rag_ask, "q2");
      harness.kernel.stop(harness.runs.all[0]?.id ?? "");
    });

    expect(h.channels).toHaveLength(1);
    expect(h.chat.queued_prompts.map((p) => p.text)).toEqual(["q2"]);
  });

  it("lets the next finished reply name the chat", async () => {
    const { h, session_id } = await stop_the_first_reply();
    const { ended } = await h.start_turn("q2", mode);
    await h.channel(1).emit({ type: "text", text: "full" }, { type: "done" });
    await ended;
    await settle();

    expect(announce).toHaveBeenCalledExactlyOnceWith("Vault chat reply ready");
    expect(h.sessions.get(session_id)?.title).toBe("A title");
  });
});

describe("an agent run stopped before it starts", () => {
  it("is not announced as ready: during the checkpoint", async () => {
    const h = create_assistant_run_harness();
    let finish!: () => void;
    h.create_checkpoint.mockReturnValue(
      new Promise((resolve) => {
        finish = () => {
          resolve({ status: "no_repo" });
        };
      }),
    );
    const { ended } = await h.start_turn("q1", "agent");
    await h.registry.execute(ACTION_IDS.rag_stop);
    finish();
    await ended;

    expect(h.channels).toHaveLength(0);
    expect(announce).not.toHaveBeenCalled();
  });

  it("is not announced as ready: while it waits for another run", async () => {
    const h = create_assistant_run_harness();
    const first = await h.start_turn("q1", "agent");
    await h.registry.execute(ACTION_IDS.rag_new_chat);
    const second = await h.start_turn("q2", "agent");
    await h.registry.execute(ACTION_IDS.rag_stop);
    await second.ended;

    expect(h.channels).toHaveLength(1);
    expect(announce).not.toHaveBeenCalled();
    await h.channel(0).emit({ type: "done" });
    await first.ended;
  });
});
