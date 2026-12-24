/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { toast } from "$lib/shared/ui/toast";
import { as_note_path } from "$lib/shared/types/ids";
import {
  TYPED_PANES,
  open_note_in,
} from "../../../helpers/editor_mode_harness";
import { deferred, guard_note_disk } from "../../../helpers/guarded_note_disk";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";

vi.setConfig({ testTimeout: 30_000 });

const FILES = { "a.md": "a text\n", "docs/b.md": "b text\n" };

let workspace: NoteWorkspace | null = null;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(toast, "error");
  vi.spyOn(toast, "warning");
});

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function workspace_on(path: string) {
  const ws = await open_note_workspace(FILES);
  workspace = ws;
  const disk = guard_note_disk(ws, FILES);
  await ws.open(path);
  return { ws, disk };
}

function press_save(ws: NoteWorkspace) {
  return ws.run(ACTION_IDS.note_request_save);
}

type LinkRepairer = { run_link_repair: () => Promise<void> };

function hold_link_repair(ws: NoteWorkspace) {
  const { release, released } = deferred();
  const repair = vi
    .spyOn(ws.app.services.note as unknown as LinkRepairer, "run_link_repair")
    .mockImplementation(() => released);
  const folder_repair = vi
    .spyOn(ws.app.services.folder as unknown as LinkRepairer, "run_link_repair")
    .mockImplementation(() => released);
  return {
    release,
    started: () =>
      vi.waitFor(() => {
        const calls = [...repair.mock.calls, ...folder_repair.mock.calls];
        if (calls.length === 0) throw new Error("no link repair");
      }),
  };
}

const MOVES: [
  string,
  string,
  string,
  (ws: NoteWorkspace) => Promise<unknown>,
][] = [
  [
    "a rename",
    "a.md",
    "new.md",
    async (ws) => {
      const note = ws.stores.notes.notes.find((entry) => entry.path === "a.md");
      await ws.run(ACTION_IDS.note_request_rename, note);
      await ws.run(ACTION_IDS.note_update_rename_name, "new");
      await ws.run(ACTION_IDS.note_confirm_rename);
    },
  ],
  [
    "a move to a folder",
    "a.md",
    "docs/a.md",
    (ws) =>
      ws.run(ACTION_IDS.filetree_move_items, {
        items: [{ path: "a.md", is_folder: false }],
        target_folder: "docs",
        overwrite: false,
      }),
  ],
  [
    "a rename of the folder",
    "docs/b.md",
    "papers/b.md",
    async (ws) => {
      await ws.run(ACTION_IDS.folder_request_rename, "docs");
      await ws.run(ACTION_IDS.folder_update_rename_name, "papers");
      await ws.run(ACTION_IDS.folder_confirm_rename);
    },
  ],
];

describe("Ctrl+S while the open note moves", () => {
  it.each(MOVES)(
    "tells the user, and the next save writes to the new path: %s",
    async (_name, old_path, new_path, move) => {
      const { ws, disk } = await workspace_on(old_path);
      const repair = hold_link_repair(ws);
      ws.type_in_visual_pane("one ");
      const moved = move(ws);
      await repair.started();
      ws.type_in_visual_pane("two ");

      await press_save(ws);

      expect(disk.text(new_path)).not.toContain("two ");
      expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(
        expect.stringMatching(/^Couldn't save /),
        expect.objectContaining({
          description: "The file was moved or no longer exists",
        }),
      );

      repair.release();
      await moved;
      await ws.settle();
      await press_save(ws);

      expect(disk.text(new_path)).toContain("two one ");
      expect(disk.text(old_path)).toBeNull();
      expect(ws.stores.editor.open_note?.is_dirty).toBe(false);
      expect(toast.error).toHaveBeenCalledTimes(1);
    },
  );

  it("saves a note while a different note moves", async () => {
    const { ws, disk } = await workspace_on("docs/b.md");
    const repair = hold_link_repair(ws);
    const moved = MOVES[0]?.[3](ws);
    await repair.started();
    ws.type_in_visual_pane("two ");

    await press_save(ws);

    expect(disk.text("docs/b.md")).toContain("two ");
    repair.release();
    await moved;
  });
});

describe("Ctrl+S that writes nothing tells the user", () => {
  it("the file changed", async () => {
    const { ws, disk } = await workspace_on("a.md");
    ws.type_in_visual_pane("mine ");
    disk.write_from_outside("a.md", "other\n");

    await press_save(ws);
    await ws.settle();

    expect(disk.text("a.md")).toBe("other\n");
    expect(ws.stores.tab.has_conflict(as_note_path("a.md"))).toBe(true);
    expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(toast.error).not.toHaveBeenCalled();

    await press_save(ws);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("the file is gone", async () => {
    const { ws, disk } = await workspace_on("a.md");
    ws.type_in_visual_pane("mine ");
    disk.remove_from_outside("a.md");

    await press_save(ws);

    expect(disk.text("a.md")).toBeNull();
    expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("the write fails", async () => {
    const { ws } = await workspace_on("a.md");
    ws.ports.notes.write_and_index_note = () =>
      Promise.reject(new Error("No space left on device"));
    ws.type_in_visual_pane("mine ");

    await press_save(ws);

    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't save a",
      expect.objectContaining({ description: "No space left on device" }),
    );
    expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
  });
});

describe("autosave that writes nothing", () => {
  it("tells the user when the write fails", async () => {
    const { ws } = await workspace_on("a.md");
    ws.ports.notes.write_and_index_note = () =>
      Promise.reject(new Error("No space left on device"));
    ws.stores.ui.set_editor_settings({
      ...ws.stores.ui.editor_settings,
      autosave_enabled: true,
      autosave_delay_ms: 10,
    });
    ws.type_in_visual_pane("mine ");

    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't save a",
        expect.objectContaining({ description: "No space left on device" }),
      );
    });
  });
});

describe("Ctrl+S directly after a key", () => {
  it.each(TYPED_PANES)("%s, %s pane: writes the text", async (mode, pane) => {
    const ws = await open_note_in(mode, FILES["a.md"]);
    workspace = ws;
    if (pane === "visual") ws.type_in_visual_pane("now ");
    else ws.type_in_source_pane("now ");

    await press_save(ws);

    expect(await ws.read("a.md")).toBe("now a text\n");
  });

  it("writes the text typed while a save runs at the next Ctrl+S", async () => {
    const { ws, disk } = await workspace_on("a.md");
    const write = ws.ports.notes.write_and_index_note.bind(ws.ports.notes);
    const { release, released } = deferred();
    ws.ports.notes.write_and_index_note = async (...args) => {
      await released;
      return write(...args);
    };
    ws.type_in_visual_pane("one ");
    const first = press_save(ws);
    await ws.settle();
    ws.type_in_visual_pane("two ");
    const second = press_save(ws);
    release();
    await Promise.all([first, second]);

    expect(disk.text("a.md")).toBe("two one a text\n");
  });
});
