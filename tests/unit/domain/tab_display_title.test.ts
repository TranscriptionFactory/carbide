import { describe, expect, it } from "vitest";
import { tab_display_title } from "$lib/features/tab/domain/tab_display_title";
import type { Tab } from "$lib/features/tab/types/tab";
import { as_note_path } from "$lib/shared/types/ids";

const base = { is_pinned: false, is_dirty: false, pane: "primary" as const };
const session_tab: Tab = {
  ...base,
  id: "s",
  title: "Assistant",
  kind: "assistant_session",
  session_id: "s1",
};
const note_tab: Tab = {
  ...base,
  id: "n",
  title: "Note",
  kind: "note",
  note_path: as_note_path("n.md"),
};

describe("tab_display_title", () => {
  it("uses the live session title for an assistant tab", () => {
    expect(tab_display_title(session_tab, () => "Live")).toBe("Live");
  });

  it("falls back to the stored title when the session is gone", () => {
    expect(tab_display_title(session_tab, () => undefined)).toBe("Assistant");
  });

  it("keeps the stored title for other tabs", () => {
    expect(tab_display_title(note_tab, () => "Live")).toBe("Note");
  });
});
