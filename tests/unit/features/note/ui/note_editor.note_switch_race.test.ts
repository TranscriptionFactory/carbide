/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { as_note_path } from "$lib/shared/types/ids";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

vi.stubGlobal("ResizeObserver", ResizeObserverStub);
vi.setConfig({ testTimeout: 30_000 });

const LATE = "LATE ";

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function workspace_on(...paths: string[]): Promise<NoteWorkspace> {
  workspace = await open_note_workspace({
    "a.md": "a text\n",
    "b.md": "b text\n",
    "c.md": "c text\n",
  });
  for (const path of paths) await workspace.open(path);
  return workspace;
}

function find_tab(ws: NoteWorkspace, path: string) {
  const tab = ws.stores.tab.find_tab_in_pane("primary", as_note_path(path));
  if (!tab) throw new Error(`${path} has no tab`);
  return tab;
}

function click_tab(ws: NoteWorkspace, path: string) {
  return ws.run(ACTION_IDS.tab_activate, find_tab(ws, path).id);
}

function active_path(ws: NoteWorkspace) {
  const tab = ws.stores.tab.active_tab;
  return tab?.kind === "note" ? tab.note_path : null;
}

async function expect_shown(ws: NoteWorkspace, path: string, text: string) {
  await ws.settle();
  expect(active_path(ws)).toBe(path);
  expect(ws.stores.editor.open_note?.meta.path).toBe(path);
  expect(ws.visual_text()).toContain(text);
}

async function expect_saves(ws: NoteWorkspace, path: string, text: string) {
  await ws.run(ACTION_IDS.note_request_save);
  expect(await ws.read(path)).toContain(text);
}

describe("a tab click while the file of another tab is read", () => {
  it("keeps the note that the editor still shows", async () => {
    const ws = await workspace_on("b.md", "a.md");
    const b_file = ws.hold_read("b.md");
    const slow = click_tab(ws, "b.md");
    await b_file.started();

    await click_tab(ws, "a.md");
    b_file.release();
    await slow;

    await expect_shown(ws, "a.md", "a text");
  });

  it("keeps an unsaved note", async () => {
    const ws = await workspace_on("b.md", "c.md");
    ws.type_in_visual_pane("UNSAVED ");
    await ws.settle();
    await ws.open("a.md");
    const b_file = ws.hold_read("b.md");
    const slow = click_tab(ws, "b.md");
    await b_file.started();

    await click_tab(ws, "c.md");
    b_file.release();
    await slow;

    await expect_shown(ws, "c.md", "UNSAVED c text");
    await expect_saves(ws, "c.md", "UNSAVED c text");
  });

  it("opens the note of the stopped read at the next click", async () => {
    const ws = await workspace_on("b.md", "a.md");
    const b_file = ws.hold_read("b.md");
    const slow = click_tab(ws, "b.md");
    await b_file.started();
    await click_tab(ws, "a.md");
    b_file.release();
    await slow;

    await click_tab(ws, "b.md");

    await expect_shown(ws, "b.md", "b text");
    ws.type_in_visual_pane("NEXT ");
    await expect_saves(ws, "b.md", "NEXT b text");
  });

  it.each([
    ["an open", ACTION_IDS.note_open, "gone.md"],
    [
      "a link",
      ACTION_IDS.note_open_wiki_link,
      { raw_path: "gone.md", base_note_path: "a.md", source: "markdown" },
    ],
  ])(
    "shows the note of the active tab after %s that fails",
    async (_name, action_id, target) => {
      const ws = await workspace_on("b.md", "a.md");
      const b_file = ws.hold_read("b.md");
      const slow = click_tab(ws, "b.md");
      await b_file.started();
      vi.spyOn(ws.app.services.note, "open_wiki_link").mockImplementation(
        (path) => ws.app.services.note.open_note(path, false),
      );

      const failed = ws.run(action_id, target);
      await ws.settle();
      b_file.release();
      await Promise.all([slow, failed]);

      await expect_shown(ws, "b.md", "b text");
    },
  );

  it("puts no note behind a tab that is not a note", async () => {
    const ws = await workspace_on("b.md", "a.md");
    const graph = ws.stores.tab.open_graph_tab("graph", "Graph");
    await ws.open("a.md");
    const b_file = ws.hold_read("b.md");
    const slow = click_tab(ws, "b.md");
    await b_file.started();

    await ws.run(ACTION_IDS.tab_activate, graph.id);
    b_file.release();
    await slow;

    expect(ws.stores.tab.active_tab_id).toBe(graph.id);
    expect(ws.stores.editor.open_note).toBeNull();
  });

  it("opens no note after the last tab closes", async () => {
    const ws = await workspace_on("b.md");
    await ws.run(ACTION_IDS.tab_close, find_tab(ws, "b.md").id);
    const b_file = ws.hold_read("b.md");
    ws.stores.tab.open_tab(as_note_path("b.md"), "b");
    const slow = click_tab(ws, "b.md");
    await b_file.started();

    await ws.run(ACTION_IDS.tab_close, find_tab(ws, "b.md").id);
    b_file.release();
    await slow;

    expect(ws.stores.tab.has_tabs).toBe(false);
    expect(ws.stores.editor.open_note).toBeNull();
  });
});

type Leave = [string, (ws: NoteWorkspace) => Promise<unknown>];

const LEAVES: Leave[] = [
  ["a tab click", (ws) => click_tab(ws, "b.md")],
  [
    "an open of a note with a tab",
    (ws) => ws.run(ACTION_IDS.note_open, "b.md"),
  ],
];

describe.each([[false], [true]])(
  "text typed while the next note is read, autosave %s",
  (autosave_enabled) => {
    async function leave_a_and_type(
      ws: NoteWorkspace,
      leave: (ws: NoteWorkspace) => Promise<unknown>,
      read_path: string,
    ) {
      ws.stores.ui.set_editor_settings({
        ...ws.stores.ui.editor_settings,
        autosave_enabled,
      });
      const file = ws.hold_read(read_path);
      const left = leave(ws);
      await file.started();
      ws.type_in_visual_pane(LATE);
      return { file, left };
    }

    it.each(LEAVES)("stays with the first note: %s", async (_name, leave) => {
      const ws = await workspace_on("b.md", "a.md");
      const { file, left } = await leave_a_and_type(ws, leave, "b.md");
      file.release();
      await left;
      await expect_shown(ws, "b.md", "b text");
      expect(ws.visual_text()).not.toContain(LATE);

      expect(find_tab(ws, "a.md").is_dirty).toBe(true);
      expect(find_tab(ws, "b.md").is_dirty).toBe(false);
      await click_tab(ws, "a.md");

      await expect_shown(ws, "a.md", "LATE a text");
      await expect_saves(ws, "a.md", "LATE a text");
    });

    it("stays with the first note: an open of a note with no tab", async () => {
      const ws = await workspace_on("a.md");
      const { file, left } = await leave_a_and_type(
        ws,
        (open) => open.run(ACTION_IDS.note_open, "c.md"),
        "c.md",
      );
      file.release();
      await left;
      await expect_shown(ws, "c.md", "c text");

      expect(find_tab(ws, "a.md").is_dirty).toBe(true);
      await click_tab(ws, "a.md");

      await expect_shown(ws, "a.md", "LATE a text");
      await expect_saves(ws, "a.md", "LATE a text");
    });

    it("stays with the first note when an unsaved note replaces it first", async () => {
      const ws = await workspace_on("c.md");
      ws.type_in_visual_pane("UNSAVED ");
      await ws.settle();
      await ws.open("b.md");
      await ws.open("a.md");
      const { file, left } = await leave_a_and_type(
        ws,
        (open) => click_tab(open, "b.md"),
        "b.md",
      );
      await click_tab(ws, "c.md");
      file.release();
      await left;
      await expect_shown(ws, "c.md", "UNSAVED c text");

      await click_tab(ws, "a.md");

      await expect_shown(ws, "a.md", "LATE a text");
    });

    it("stays with the first note when its tab is clicked again", async () => {
      const ws = await workspace_on("b.md", "a.md");
      const { file, left } = await leave_a_and_type(
        ws,
        (open) => click_tab(open, "b.md"),
        "b.md",
      );
      await click_tab(ws, "a.md");
      file.release();
      await left;

      await expect_shown(ws, "a.md", "LATE a text");
      await expect_saves(ws, "a.md", "LATE a text");
    });

    it("stays with the first note when a tab that is not a note replaces it", async () => {
      const ws = await workspace_on("b.md", "a.md");
      const graph = ws.stores.tab.open_graph_tab("graph", "Graph");
      await ws.open("a.md");
      const { file, left } = await leave_a_and_type(
        ws,
        (open) => click_tab(open, "b.md"),
        "b.md",
      );
      await ws.run(ACTION_IDS.tab_activate, graph.id);
      file.release();
      await left;

      await ws.open("a.md");

      await expect_shown(ws, "a.md", "LATE a text");
    });

    it("stays with the first note when a new note replaces it", async () => {
      const ws = await workspace_on("b.md", "a.md");
      const { file, left } = await leave_a_and_type(
        ws,
        (open) => click_tab(open, "b.md"),
        "b.md",
      );
      await ws.run(ACTION_IDS.note_create);
      const draft = ws.stores.editor.open_note?.meta.path;
      file.release();
      await left;
      expect(ws.stores.editor.open_note?.meta.path).toBe(draft);

      await click_tab(ws, "a.md");

      await expect_shown(ws, "a.md", "LATE a text");
    });
  },
);

it("keeps source text typed while the next note is read", async () => {
  const ws = await workspace_on("b.md", "a.md");
  await ws.run(ACTION_IDS.editor_toggle_mode);
  await ws.source_ready();
  const b_file = ws.hold_read("b.md");
  const left = click_tab(ws, "b.md");
  await b_file.started();
  ws.type_in_source_pane(LATE);
  b_file.release();
  await left;
  await ws.settle();
  expect(ws.source_text()).toBe("b text\n");

  await click_tab(ws, "a.md");
  await ws.settle();

  expect(ws.source_text()).toBe("LATE a text\n");
  await expect_saves(ws, "a.md", "LATE a text");
});

it("does not mark the first note as unsaved when nothing was typed", async () => {
  const ws = await workspace_on("b.md", "a.md");
  await click_tab(ws, "b.md");
  await expect_shown(ws, "b.md", "b text");
  expect(find_tab(ws, "a.md").is_dirty).toBe(false);
  expect(ws.stores.tab.get_cached_note(find_tab(ws, "a.md").id)).toBeNull();
});

it("keeps the text typed in the first note when the read of the next note fails", async () => {
  const ws = await workspace_on("b.md", "a.md");
  const b_file = ws.hold_read("b.md", new Error("The disk is not ready"));
  const left = click_tab(ws, "b.md");
  await b_file.started();
  ws.type_in_visual_pane(LATE);
  b_file.release();
  await left;
  await ws.settle();

  expect(find_tab(ws, "a.md").is_dirty).toBe(true);
  await click_tab(ws, "a.md");
  await expect_shown(ws, "a.md", "LATE a text");
});
