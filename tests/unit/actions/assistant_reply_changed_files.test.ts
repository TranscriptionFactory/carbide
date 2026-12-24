// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { AssistantMessage, RunEvent } from "$lib/features/assistant";
import { create_assistant_run_harness } from "../helpers/assistant_run_harness";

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

const done: RunEvent = { type: "done" };

function edit_events(id: string, path: string, ok = true): RunEvent[] {
  return [
    {
      type: "tool_start",
      id,
      name: "Edit",
      kind: "edit",
      input_summary: path,
      paths: [path],
      mutating: true,
      locations: [],
    },
    { type: "tool_end", id, name: "Edit", ok, paths: [path], mutating: true },
  ];
}

function create_harness() {
  const h = create_assistant_run_harness({
    services: {
      note: { read_note: () => Promise.reject(new Error("not on disk")) },
    },
  });
  vi.spyOn(h.registry, "execute");
  h.registry.register({
    id: "folder.refresh_tree",
    label: "Refresh",
    execute: () => {},
  });
  let run = 0;
  return {
    ...h,
    async turn(prompt: string, events: RunEvent[]) {
      const { ended } = await h.start_turn(prompt, "agent");
      await h.channel(run).emit(...events, { type: "text", text: "ok" }, done);
      run += 1;
      await ended;
    },
    replies: (): AssistantMessage[] =>
      h.chat.messages.filter((m) => m.role === "assistant" && !m.notice),
  };
}

describe("the files of an agent reply", () => {
  it("are recorded on the reply that wrote them, with its run", async () => {
    const h = create_harness();

    await h.turn("first", edit_events("1", "a.md"));
    await h.turn("second", edit_events("2", "b.md"));

    const [first, second] = h.replies();
    expect(first?.changed_files).toEqual(["a.md"]);
    expect(second?.changed_files).toEqual(["b.md"]);
    expect(first?.run_id).toBe(h.runs.all[0]?.id);
    expect(second?.run_id).toBe(h.runs.all[1]?.id);
    expect(h.chat.active?.changed_files).toEqual(["a.md", "b.md"]);
  });

  it("are recorded again when a later turn writes the same note", async () => {
    const h = create_harness();

    await h.turn("first", edit_events("1", "a.md"));
    await h.turn("again", edit_events("2", "a.md"));

    expect(h.replies().map((m) => m.changed_files)).toEqual([
      ["a.md"],
      ["a.md"],
    ]);
  });

  it("are none when the write failed", async () => {
    const h = create_harness();

    await h.turn("first", edit_events("1", "a.md"));
    await h.turn("second", edit_events("2", "a.md", false));

    expect(h.replies()[1]?.changed_files).toEqual([]);
  });

  it("are saved with the chat", async () => {
    const h = create_harness();

    await h.turn("first", edit_events("1", "a.md"));

    const saved = h.save_session.mock.calls.at(-1)?.[1];
    const reply = saved?.messages.find((m) => m.role === "assistant");
    expect(reply?.changed_files).toEqual(["a.md"]);
  });
});
