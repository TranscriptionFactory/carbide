import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { RunEvent } from "$lib/features/assistant";
import { create_assistant_run_harness } from "../helpers/assistant_run_harness";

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

const session: RunEvent = { type: "session", provider_session_id: "agent-1" };
const text: RunEvent = { type: "text", text: "working" };
const done: RunEvent = { type: "done" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("Auto-approve switched before the agent names its session", () => {
  it.each([true, false])(
    "sends the switch to %s once it does",
    async (enabled) => {
      const h = create_assistant_run_harness();
      h.chat.set_auto_approve(!enabled);
      const { ended } = await h.start_turn("tidy up", "agent");
      expect(h.channel(0).request).toMatchObject({
        request: { auto_approve: !enabled },
      });

      await h.registry.execute(ACTION_IDS.assistant_set_auto_approve, enabled);
      expect(h.set_auto_approve).not.toHaveBeenCalled();
      await h.channel(0).emit(session, text);

      expect(h.set_auto_approve.mock.calls).toEqual([["agent-1", enabled]]);
      await h.channel(0).emit(done);
      await ended;
    },
  );

  it("sends nothing when the switch did not move", async () => {
    const h = create_assistant_run_harness();
    h.chat.set_auto_approve(true);
    const { ended } = await h.start_turn("tidy up", "agent");
    await h.channel(0).emit(session, text, done);
    await ended;

    expect(h.set_auto_approve).not.toHaveBeenCalled();
  });

  it("tells the user when the agent cannot be told", async () => {
    const h = create_assistant_run_harness();
    h.chat.set_auto_approve(true);
    const { ended } = await h.start_turn("tidy up", "agent");
    h.set_auto_approve.mockRejectedValue(new Error("gone"));

    await h.registry.execute(ACTION_IDS.assistant_set_auto_approve, false);
    await h.channel(0).emit(session, done);
    await ended;

    expect(toast.error).toHaveBeenCalledWith(
      expect.stringContaining("Couldn't change auto-approve"),
      expect.anything(),
    );
  });
});
