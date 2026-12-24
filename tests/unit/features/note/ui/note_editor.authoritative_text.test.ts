/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import {
  open_note_in,
  saved_text,
  type_after,
  TYPED_PANES,
  wait_for_sync,
  type EditorViewMode,
} from "../../../helpers/editor_mode_harness";
import type { NoteWorkspace } from "../../../helpers/note_workspace_harness";

vi.setConfig({ testTimeout: 30_000 });

const PLAIN = "a text\n";

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
});

async function open_in(mode: EditorViewMode, markdown: string) {
  workspace = await open_note_in(mode, markdown);
  return workspace;
}

describe("a write of a different part of the app", () => {
  it.each(TYPED_PANES)("keeps typed text, %s, %s pane", async (mode, pane) => {
    const ws = await open_in(mode, PLAIN);
    const note = ws.app.services.note;
    const path = as_note_path("a.md");
    type_after(ws, pane, "a text");
    const live = await note.read_authoritative_markdown(path);
    expect(live).toBe("a text typed\n");
    const is_written = await note.commit_authoritative_markdown(
      path,
      as_markdown_text(String(live)),
      as_markdown_text("a text typed\n\nadded\n"),
    );
    expect(is_written).toBe(true);
    expect(await ws.read("a.md")).toBe("a text typed\n\nadded\n");
    expect(await saved_text(ws)).toBe("a text typed\n\nadded\n");
  });

  it.each(TYPED_PANES)(
    "puts the text in the note and the file, %s, %s pane",
    async (mode, pane) => {
      const ws = await open_in(mode, PLAIN);
      type_after(ws, pane, "a text");
      await wait_for_sync();
      const note = ws.app.services.note;
      const path = as_note_path("a.md");
      const live = await note.read_authoritative_markdown(path);
      await note.commit_authoritative_markdown(
        path,
        as_markdown_text(String(live)),
        as_markdown_text("a text typed\n\nadded\n"),
      );
      expect(await saved_text(ws)).toBe("a text typed\n\nadded\n");
    },
  );

  it("refuses a write that does not know the source edits", async () => {
    const ws = await open_in("source mode", PLAIN);
    type_after(ws, "source", "a text");
    const is_written = await ws.app.services.note.commit_authoritative_markdown(
      as_note_path("a.md"),
      as_markdown_text(PLAIN),
      as_markdown_text("replaced\n"),
    );
    expect(is_written).toBe(false);
    expect(await saved_text(ws)).toBe("a text typed\n");
  });
});
