import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { RunEvent } from "$lib/features/assistant";
import { format_edit_block } from "$lib/features/assistant/domain/edit_blocks";
import { create_assistant_run_harness } from "../helpers/assistant_run_harness";

vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

const text = (value: string): RunEvent => ({ type: "text", text: value });
const done: RunEvent = { type: "done", stats: {} };

let clock = 0;

beforeEach(() => {
  clock = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function last_reply(h: ReturnType<typeof create_assistant_run_harness>) {
  return h.chat.messages.findLast((message) => message.role === "assistant");
}

it.each(["ask", "agent"] as const)(
  "%s: a finished reply holds the time of its turn, and it is saved",
  async (mode) => {
    const h = create_assistant_run_harness();
    const { ended } = await h.start_turn("q", mode);
    await h.channel(0).emit(text("half"));
    clock += 12_000;
    await h.channel(0).emit(text(" whole"), done);
    await ended;

    expect(last_reply(h)).toMatchObject({ duration_ms: 12_000 });
    expect(
      h.save_session.mock.calls.at(-1)?.[1].messages.at(-1)?.duration_ms,
    ).toBe(12_000);
  },
);

it.each(["ask", "agent"] as const)(
  "%s: a stopped reply holds the time",
  async (mode) => {
    const h = create_assistant_run_harness();
    const { ended } = await h.start_turn("q", mode);
    await h.channel(0).emit(text("half"));
    clock += 5000;
    await h.registry.execute(ACTION_IDS.rag_stop);
    await ended;

    expect(last_reply(h)).toMatchObject({ stopped: true, duration_ms: 5000 });
  },
);

it.each(["ask", "agent"] as const)(
  "%s: a failed reply holds the time",
  async (mode) => {
    const h = create_assistant_run_harness();
    const { ended } = await h.start_turn("q", mode);
    await h.channel(0).emit(text("half"));
    clock += 7000;
    await h.channel(0).emit({ type: "error", message: "boom" });
    await ended;

    const reply = last_reply(h);
    expect(reply?.error).toBeTruthy();
    expect(reply?.duration_ms).toBe(7000);
  },
);

it("does not count the wait for the agent of another chat", async () => {
  const h = create_assistant_run_harness();
  const first = await h.start_turn("one", "agent");
  h.chat.start_new_session();
  const second = await h.start_turn("two", "agent");
  clock += 60_000;
  await h.channel(0).emit(text("first"), done);
  await first.ended;
  clock += 3000;
  await h.channel(1).emit(text("second"), done);
  await second.ended;

  expect(last_reply(h)).toMatchObject({
    content: "second",
    duration_ms: 3000,
  });
});

it("the reply of an edit holds the time and the run of its proposal", async () => {
  const h = create_assistant_run_harness();
  h.open_note("a.md", "hello");
  const { ended } = await h.start_turn("greet", "edit");
  clock += 4000;
  await h.channel(0).emit(text(format_edit_block("hello", "goodbye")), done);
  await ended;

  const [proposal] = h.proposals.proposals;
  expect(proposal?.origin.run_id).toBeTruthy();
  expect(last_reply(h)).toMatchObject({
    duration_ms: 4000,
    run_id: proposal?.origin.run_id,
  });
  expect(last_reply(h)?.content).not.toContain("review centre");
});
