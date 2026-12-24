import { beforeEach, describe, expect, it, vi } from "vitest";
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

const wrote_a_note: RunEvent[] = [
  {
    type: "tool_start",
    id: "t1",
    name: "create_note",
    kind: "edit",
    input_summary: "{}",
    paths: ["new.md"],
    mutating: true,
    locations: [],
  },
  {
    type: "tool_end",
    id: "t1",
    name: "create_note",
    ok: true,
    paths: ["new.md"],
    mutating: true,
  },
];
const reply: RunEvent = { type: "text", text: "Created it." };

function titled_harness() {
  const h = create_assistant_run_harness();
  h.stores.tab = {
    active_tab_id: null,
    conflicted_note_paths: new Map(),
    find_tab_by_path: () => null,
    invalidate_cache_by_path: vi.fn(),
  };
  h.registry.register({
    id: "folder.refresh_tree",
    label: "Refresh Tree",
    execute: vi.fn(),
  });
  h.session_service.generate_title.mockResolvedValue("New note" as never);
  return h;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a first agent turn that ends with a notice", () => {
  it.each<[string, RunEvent[]]>([
    [
      "a note the turn could not propose",
      [...wrote_a_note, reply, { type: "done" }],
    ],
    [
      "the step limit",
      [reply, { type: "done", stats: { num_turns: 16, stopped_at_cap: true } }],
    ],
  ])(
    "is titled, and its reply can be regenerated: %s",
    async (_case, events) => {
      const h = titled_harness();
      const { ended, session_id } = await h.start_turn(
        "create a note",
        "agent",
      );
      await h.channel(0).emit(...events);
      await ended;

      const messages = h.sessions.get(session_id)?.messages ?? [];
      expect(messages.map((m) => `${m.role}:${m.content}`)).toEqual([
        "user:create a note",
        "assistant:Created it.",
        expect.stringMatching(/^assistant:(No proposals|Stopped after)/),
      ]);
      expect(h.sessions.get(session_id)?.title).toBe("New note");
      expect(h.chat.last_reply_id).toBe(messages[1]?.id);
    },
  );
});
