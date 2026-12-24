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

async function workspace_on(...paths: string[]) {
  const ws = await open_note_workspace({
    "zed.md": "zed text\n",
    "clean.md": "clean text\n",
    "docs/deep.md": "deep text\n",
  });
  workspace = ws;
  const watcher = await connect_watcher(ws);
  for (const path of paths) await ws.open(path);
  return { ws, watcher };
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

const RENAME = { from: "zed.md", to: "archive/new.md" };

describe("a note that an agent renames keeps its tab", () => {
  it("as the active note", async () => {
    const { ws, watcher } = await workspace_on("clean.md", "zed.md");
    await watcher.agent_moves(RENAME);
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md", RENAME.to]);
    expect_active(ws, RENAME.to, "zed text");
  });

  it("as a background tab", async () => {
    const { ws, watcher } = await workspace_on("zed.md", "clean.md");
    await watcher.agent_moves(RENAME);
    await ws.settle();
    expect(tab_paths(ws)).toEqual([RENAME.to, "clean.md"]);
    expect_active(ws, "clean.md", "clean text");
  });

  it("in the second pane", async () => {
    const { ws, watcher } = await workspace_on("clean.md");
    await ws.run(ACTION_IDS.tab_open_to_side, "zed.md");
    await ws.settle();
    await watcher.agent_moves(RENAME);
    await ws.settle();
    expect(tab_paths(ws, "secondary")).toEqual([RENAME.to]);
    expect(tab_paths(ws)).toEqual(["clean.md"]);
  });

  it("with its unsaved text, which a save writes to the new path", async () => {
    const { ws, watcher } = await workspace_on("clean.md", "zed.md");
    ws.type_in_visual_pane(UNSAVED);
    await ws.settle();
    await watcher.agent_moves(RENAME);
    await ws.settle();
    expect_active(ws, RENAME.to, `${UNSAVED}zed text`);
    expect(ws.stores.tab.has_conflict(as_note_path(RENAME.to))).toBe(false);
    const write = vi.spyOn(ws.ports.notes, "write_and_index_note");
    await ws.run(ACTION_IDS.note_request_save);
    await ws.settle();
    expect(write.mock.calls.map(([, path]) => path)).toEqual([RENAME.to]);
  });

  it("after a rename and a rename back", async () => {
    const { ws, watcher } = await workspace_on("clean.md", "zed.md");
    await watcher.agent_moves(RENAME);
    await watcher.agent_moves({ from: RENAME.to, to: RENAME.from });
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md", "zed.md"]);
    expect_active(ws, "zed.md", "zed text");
  });

  it("when a tool moves its folder", async () => {
    const { ws, watcher } = await workspace_on("clean.md", "docs/deep.md");
    await watcher.agent_moves(
      { from: "docs", to: "archive/docs" },
      { is_folder: true },
    );
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md", "archive/docs/deep.md"]);
    expect_active(ws, "archive/docs/deep.md", "deep text");
  });
});

describe("a move of an agent changes no other tab", () => {
  it("when the move fails", async () => {
    const { ws, watcher } = await workspace_on("clean.md", "zed.md");
    await watcher.agent_moves(RENAME, { fails: true });
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md", "zed.md"]);
    expect_active(ws, "zed.md", "zed text");
  });

  it("when the note is in a vault that is not open", async () => {
    const { ws, watcher } = await workspace_on("clean.md", "zed.md");
    await watcher.agent_moves(RENAME, { fails: true, vault_id: "other" });
    watcher.report_delete("zed.md");
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md"]);
  });

  it("when a different program deletes the note some seconds later", async () => {
    const { ws, watcher } = await workspace_on("clean.md", "zed.md");
    await watcher.agent_moves(RENAME, { fails: true });
    const now = Date.now();
    vi.spyOn(Date, "now").mockReturnValue(now + AFTER_THE_MOVE_MS);
    watcher.report_delete("zed.md");
    await ws.settle();
    expect(tab_paths(ws)).toEqual(["clean.md"]);
  });
});
