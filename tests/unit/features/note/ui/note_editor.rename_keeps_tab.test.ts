/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { connect_watcher } from "../../../helpers/note_watcher_events";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";
import { as_note_path } from "$lib/shared/types/ids";
import type { Pane } from "$lib/features/tab";

const AFTER_THE_MOVE_MS = 3_000;
const UNSAVED = "UNSAVED ";

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function vault_id_of(ws: NoteWorkspace) {
  const vault = ws.stores.vault.vault;
  if (!vault) throw new Error("no vault");
  return vault.id;
}

async function workspace_on(...paths: string[]) {
  const ws = await open_note_workspace({
    "zed.md": "zed text\n",
    "clean.md": "clean text\n",
    "docs/deep.md": "deep text\n",
  });
  workspace = ws;
  const watcher = await connect_watcher(ws);
  ws.stores.notes.set_notes(await ws.ports.notes.list_notes(vault_id_of(ws)));
  ws.stores.notes.add_folder_path("docs");
  ws.stores.notes.add_folder_path("archive");
  for (const path of paths) await ws.open(path);
  return { ws, watcher };
}

async function rename(ws: NoteWorkspace, from: string, name: string) {
  const note = ws.stores.notes.notes.find((entry) => entry.path === from);
  expect(note).toBeDefined();
  await ws.run(ACTION_IDS.note_request_rename, note);
  await ws.run(ACTION_IDS.note_update_rename_name, name);
  await ws.run(ACTION_IDS.note_confirm_rename);
  await ws.settle();
}

async function move(ws: NoteWorkspace, path: string, target_folder: string) {
  await ws.run(ACTION_IDS.filetree_move_items, {
    items: [{ path, is_folder: false }],
    target_folder,
    overwrite: false,
  });
  await ws.settle();
}

function tab_paths(ws: NoteWorkspace, pane: Pane = "primary") {
  return ws.stores.tab.tabs.flatMap((tab) =>
    tab.kind === "note" && tab.pane === pane ? [tab.note_path] : [],
  );
}

function expect_active(ws: NoteWorkspace, path: string, text: string) {
  const tab = ws.stores.tab.active_tab;
  expect(tab?.kind === "note" && tab.note_path).toBe(path);
  expect(ws.stores.editor.open_note?.meta.path).toBe(path);
  expect(ws.visual_text()).toContain(text);
}

const MOVES: [string, string, (ws: NoteWorkspace) => Promise<void>][] = [
  ["a rename", "new.md", (ws) => rename(ws, "zed.md", "new")],
  ["a change of the case", "Zed.md", (ws) => rename(ws, "zed.md", "Zed")],
  [
    "a move to a folder",
    "archive/zed.md",
    (ws) => move(ws, "zed.md", "archive"),
  ],
];

// The first path and "Zed.md" are one path when the case does not count.
const MOVES_TO_A_NEW_NAME = MOVES.filter(([, path]) => path !== "Zed.md");

describe("a note that Carbide moves keeps its tab", () => {
  it.each(MOVES)("%s of the active note", async (_name, path, run) => {
    const { ws } = await workspace_on("clean.md", "zed.md");
    await run(ws);
    expect(tab_paths(ws)).toEqual(["clean.md", path]);
    expect_active(ws, path, "zed text");
  });

  it.each(MOVES)("%s of a background tab", async (_name, path, run) => {
    const { ws } = await workspace_on("zed.md", "clean.md");
    await run(ws);
    expect(tab_paths(ws)).toEqual([path, "clean.md"]);
    expect_active(ws, "clean.md", "clean text");
  });

  it.each(MOVES)("%s in split view", async (_name, path, run) => {
    const { ws } = await workspace_on("clean.md", "zed.md");
    await ws.split();
    await run(ws);
    expect_active(ws, path, "zed text");
    expect(ws.source_text()).toContain("zed text");
  });

  it.each(MOVES)(
    "%s of a note in the second pane",
    async (_name, path, run) => {
      const { ws } = await workspace_on("clean.md");
      await ws.run(ACTION_IDS.tab_open_to_side, "zed.md");
      await ws.settle();
      await run(ws);
      expect(tab_paths(ws, "secondary")).toEqual([path]);
      expect(tab_paths(ws)).toEqual(["clean.md"]);
    },
  );

  it.each(MOVES)("%s of a note with unsaved text", async (_name, path, run) => {
    const { ws } = await workspace_on("clean.md", "zed.md");
    ws.type_in_visual_pane(UNSAVED);
    await ws.settle();
    await run(ws);
    expect_active(ws, path, `${UNSAVED}zed text`);
    expect(ws.stores.tab.has_conflict(as_note_path(path))).toBe(false);
    expect(await ws.read(path)).toContain(`${UNSAVED}zed text`);
  });

  it("a rename from the file tree", async () => {
    const { ws } = await workspace_on("clean.md", "zed.md");
    await ws.run(ACTION_IDS.file_start_inline_rename, "note", "zed.md", "zed");
    await ws.run(ACTION_IDS.file_update_inline_rename, "new");
    await ws.run(ACTION_IDS.note_commit_inline_rename);
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md", "new.md"]);
    expect_active(ws, "new.md", "zed text");
  });

  it("a rename and a rename back", async () => {
    const { ws } = await workspace_on("clean.md", "zed.md");
    await rename(ws, "zed.md", "new");
    await rename(ws, "new.md", "zed");
    expect(tab_paths(ws)).toEqual(["clean.md", "zed.md"]);
    expect_active(ws, "zed.md", "zed text");
  });

  it("a move and its undo", async () => {
    const { ws } = await workspace_on("clean.md", "zed.md");
    await move(ws, "zed.md", "archive");
    await ws.run(ACTION_IDS.filetree_undo_move, {
      vault_id: vault_id_of(ws),
      moves: [
        {
          item: { path: "archive/zed.md", is_folder: false },
          origin_folder: "",
        },
      ],
    });
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md", "zed.md"]);
    expect_active(ws, "zed.md", "zed text");
  });

  it("a move of its folder when the system reports each note", async () => {
    const { ws, watcher } = await workspace_on("clean.md", "docs/deep.md");
    const move_items = ws.ports.notes.move_items.bind(ws.ports.notes);
    ws.ports.notes.move_items = async (...args) => {
      const results = await move_items(...args);
      watcher.report_rename({
        from: "docs/deep.md",
        to: "archive/docs/deep.md",
      });
      return results;
    };
    await ws.run(ACTION_IDS.filetree_move_items, {
      items: [{ path: "docs", is_folder: true }],
      target_folder: "archive",
      overwrite: false,
    });
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md", "archive/docs/deep.md"]);
    expect_active(ws, "archive/docs/deep.md", "deep text");
  });

  it("a rename that takes longer than the time limit of a self-write", async () => {
    const { ws } = await workspace_on("clean.md", "zed.md");
    const rename_note = ws.ports.notes.rename_note.bind(ws.ports.notes);
    const start = Date.now();
    ws.ports.notes.rename_note = (...args) => {
      vi.spyOn(Date, "now").mockReturnValue(start + AFTER_THE_MOVE_MS);
      return rename_note(...args);
    };
    await rename(ws, "zed.md", "new");
    expect(tab_paths(ws)).toEqual(["clean.md", "new.md"]);
    expect_active(ws, "new.md", "zed text");
  });

  it("a rename that replaces a note with a background tab", async () => {
    const { ws } = await workspace_on("clean.md", "zed.md");
    await rename(ws, "zed.md", "clean");
    expect(ws.stores.ui.rename_note_dialog.show_overwrite_confirm).toBe(true);
    await ws.run(ACTION_IDS.note_confirm_rename_overwrite);
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md"]);
    expect_active(ws, "clean.md", "zed text");
  });
});

describe("a new note of another program at the old path", () => {
  it.each(MOVES_TO_A_NEW_NAME)(
    "shows in the tree and does not take the tab after %s",
    async (_name, path, run) => {
      const { ws, watcher } = await workspace_on("clean.md", "zed.md");
      await run(ws);
      const execute = vi.spyOn(ws.app.action_registry, "execute");
      await new Promise((resolve) => setTimeout(resolve, 400));
      execute.mockClear();
      await watcher.report_new_note("zed.md", "new text\n");
      await vi.waitFor(() => {
        expect(execute).toHaveBeenCalledWith(ACTION_IDS.folder_refresh_tree);
      });
      expect(tab_paths(ws)).toEqual(["clean.md", path]);
      expect_active(ws, path, "zed text");
    },
  );
});

describe("a delete by another program still closes the tab", () => {
  it("of a note that Carbide did not move", async () => {
    const { ws, watcher } = await workspace_on("clean.md", "zed.md");
    watcher.report_delete("zed.md");
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md"]);
  });

  it.each(MOVES_TO_A_NEW_NAME)(
    "at the new path right after %s",
    async (_name, path, run) => {
      const { ws, watcher } = await workspace_on("clean.md", "zed.md");
      await run(ws);
      watcher.report_delete(path);
      await ws.settle();
      expect(tab_paths(ws)).toEqual(["clean.md"]);
    },
  );

  it("at the first path some seconds after a move back", async () => {
    const { ws, watcher } = await workspace_on("clean.md", "zed.md");
    await move(ws, "zed.md", "archive");
    await move(ws, "archive/zed.md", "");
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + AFTER_THE_MOVE_MS);
    watcher.report_delete("zed.md");
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md"]);
  });
});
