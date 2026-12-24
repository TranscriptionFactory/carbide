/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function workspace_on(path: string): Promise<NoteWorkspace> {
  workspace = await open_note_workspace({
    "a.md": "text\n",
    "b.md": "other\n",
  });
  await workspace.open(path);
  return workspace;
}

function tab_of(ws: NoteWorkspace, path: string) {
  const tab = ws.stores.tab.find_tab_in_pane("primary", as_note_path(path));
  if (!tab) throw new Error(`${path} has no tab`);
  return tab;
}

async function type(ws: NoteWorkspace, text: string) {
  ws.type_in_visual_pane(text);
  await vi.waitFor(() => {
    expect(ws.stores.editor.open_note?.markdown).toContain(text);
  });
}

async function open_pdf(ws: NoteWorkspace) {
  await ws.run(ACTION_IDS.document_open, "paper.pdf");
  await ws.settle();
}

async function click_tab(ws: NoteWorkspace, path: string) {
  await ws.run(ACTION_IDS.tab_activate, tab_of(ws, path).id);
  await ws.settle();
}

async function save(ws: NoteWorkspace) {
  await ws.run(ACTION_IDS.note_request_save);
  await ws.settle();
}

function cached(ws: NoteWorkspace, path: string) {
  return ws.stores.tab.get_cached_note(tab_of(ws, path).id);
}

async function expect_saved_text(ws: NoteWorkspace, text: string) {
  await vi.waitFor(() => {
    expect(ws.stores.editor.open_note?.meta.path).toBe("a.md");
    expect(ws.visual_text()).toBe(text);
  });
  expect(await ws.read("a.md")).toContain(text);
  expect(ws.stores.editor.open_note?.is_dirty).toBe(false);
  expect(tab_of(ws, "a.md").is_dirty).toBe(false);
}

const RETURNS: [string, (ws: NoteWorkspace) => Promise<void>][] = [
  ["its tab", (ws) => click_tab(ws, "a.md")],
  ["the tree", (ws) => ws.open("a.md")],
];

describe("a note that was saved after its tab kept unsaved text", () => {
  it.each(RETURNS)(
    "shows the saved text through %s, after a PDF and a different note",
    async (_, go_back) => {
      const ws = await workspace_on("a.md");
      await type(ws, "ONE ");
      await open_pdf(ws);
      await click_tab(ws, "a.md");
      await type(ws, "TWO ");
      await save(ws);
      await open_pdf(ws);
      await ws.open("b.md");

      await go_back(ws);

      await expect_saved_text(ws, "TWO ONE text");
    },
  );

  it("shows the saved text when a tab click had shown the unsaved text", async () => {
    const ws = await workspace_on("a.md");
    await type(ws, "ONE ");
    await ws.open("b.md");
    await click_tab(ws, "a.md");
    await type(ws, "TWO ");

    await save(ws);
    expect(cached(ws, "a.md")).toBeNull();
    await open_pdf(ws);
    await ws.open("b.md");
    await click_tab(ws, "a.md");

    await expect_saved_text(ws, "TWO ONE text");
  });
});

describe("a note with no unsaved text", () => {
  it("clears an older unsaved text of its tab when the user leaves it", async () => {
    const ws = await workspace_on("a.md");
    const note = ws.stores.editor.open_note;
    if (!note) throw new Error("no open note");
    ws.stores.tab.set_cached_note(tab_of(ws, "a.md").id, {
      ...note,
      markdown: as_markdown_text("old\n"),
      is_dirty: true,
    });

    await open_pdf(ws);
    await ws.open("b.md");
    await click_tab(ws, "a.md");

    await expect_saved_text(ws, "text");
  });
});

describe("a save that ends after the note was left", () => {
  it("keeps the text that was typed during the save", async () => {
    const ws = await workspace_on("a.md");
    const write = ws.ports.notes.write_and_index_note.bind(ws.ports.notes);
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    const write_note = vi
      .spyOn(ws.ports.notes, "write_and_index_note")
      .mockImplementation(async (...args) => {
        await released;
        return write(...args);
      });
    await type(ws, "ONE ");
    const saved = ws.run(ACTION_IDS.note_request_save);
    await vi.waitFor(() => {
      expect(write_note).toHaveBeenCalled();
    });
    await type(ws, "TWO ");
    await ws.open("b.md");

    release();
    await saved;
    await click_tab(ws, "a.md");

    await vi.waitFor(() => {
      expect(ws.visual_text()).toBe("TWO ONE text");
    });
    expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
  });
});
