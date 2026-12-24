/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { FormatOnSaveHook } from "$lib/features/note/application/note_service";
import { toast } from "$lib/shared/ui/toast";
import { as_note_path } from "$lib/shared/types/ids";
import { create_test_vault } from "../../../helpers/test_fixtures";
import { deferred, guard_note_disk } from "../../../helpers/guarded_note_disk";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";

vi.setConfig({ testTimeout: 30_000 });

const FILES = {
  "a.md": "a text\n",
  "docs/b.md": "b text\n",
  "other.md": "other text\n",
};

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

async function rename_note(ws: NoteWorkspace, path = "a.md", name = "new") {
  const note = ws.stores.notes.notes.find((entry) => entry.path === path);
  await ws.run(ACTION_IDS.note_request_rename, note);
  await ws.run(ACTION_IDS.note_update_rename_name, name);
  await ws.run(ACTION_IDS.note_confirm_rename);
}

function move_note(ws: NoteWorkspace) {
  return ws.run(ACTION_IDS.filetree_move_items, {
    items: [{ path: "a.md", is_folder: false }],
    target_folder: "docs",
    overwrite: false,
  });
}

async function rename_folder(ws: NoteWorkspace) {
  await ws.run(ACTION_IDS.folder_request_rename, "docs");
  await ws.run(ACTION_IDS.folder_update_rename_name, "papers");
  await ws.run(ACTION_IDS.folder_confirm_rename);
}

type IndexMethod =
  | "rename_note_path"
  | "rename_folder_paths"
  | "list_note_paths_by_prefix";

// The index of a vault answers after its migration, which can take minutes.
function hold_index(ws: NoteWorkspace) {
  const { release, released } = deferred();
  const methods: IndexMethod[] = [
    "rename_note_path",
    "rename_folder_paths",
    "list_note_paths_by_prefix",
  ];
  const calls = methods.map((method) => {
    const answer = ws.ports.index[method].bind(ws.ports.index) as (
      ...args: unknown[]
    ) => Promise<unknown>;
    return vi.spyOn(ws.ports.index, method).mockImplementation((async (
      ...args: unknown[]
    ) => {
      await released;
      return answer(...args);
    }) as never);
  });
  const find_link_sources = ws.ports.search.find_link_sources.bind(
    ws.ports.search,
  );
  calls.push(
    vi
      .spyOn(ws.ports.search, "find_link_sources")
      .mockImplementation(async (...args) => {
        await released;
        return find_link_sources(...args);
      }) as never,
  );
  return {
    release,
    is_asked: () =>
      vi.waitFor(() => {
        if (calls.every(({ mock }) => mock.calls.length === 0)) {
          throw new Error("the move did not ask the index");
        }
      }),
  };
}

// True when the promise ends with no answer of the index.
async function ends_soon(work: Promise<unknown>) {
  const late = new Promise<false>((resolve) => {
    setTimeout(() => {
      resolve(false);
    }, 500);
  });
  return Promise.race([work.then(() => true as const), late]);
}

const MOVES: [
  string,
  string,
  string,
  (ws: NoteWorkspace) => Promise<unknown>,
][] = [
  ["a rename", "a.md", "new.md", (ws) => rename_note(ws)],
  ["a move to a folder", "a.md", "docs/a.md", move_note],
  ["a rename of the folder", "docs/b.md", "papers/b.md", rename_folder],
];

describe.each(MOVES)(
  "while the index is busy: %s",
  (_name, old_path, new_path, move) => {
    it("Ctrl+S writes the file at once", async () => {
      const { ws, disk } = await workspace_on(old_path);
      const index = hold_index(ws);
      ws.type_in_visual_pane("one ");
      const moved = move(ws);
      await index.is_asked();
      await ws.settle();
      ws.type_in_visual_pane("two ");

      const is_saved = await ends_soon(press_save(ws));
      const written = disk
        .paths()
        .map((path) => disk.text(path))
        .join("");
      index.release();
      await moved;
      await ws.settle();

      expect(is_saved).toBe(true);
      expect(written).toContain("two one ");
      expect(disk.text(new_path)).toContain("two one ");
      expect(disk.text(old_path)).toBeNull();
      expect(ws.stores.editor.open_note?.meta.path).toBe(new_path);
      expect(ws.stores.editor.open_note?.is_dirty).toBe(false);
      expect(ws.stores.tab.active_tab).toMatchObject({ note_path: new_path });
      expect(toast.error).not.toHaveBeenCalled();
      expect(toast.warning).not.toHaveBeenCalled();
    });

    it.each([true, false])(
      "a tab change keeps the typed text, autosave %s",
      async (autosave_enabled) => {
        const { ws, disk } = await workspace_on(old_path);
        ws.stores.ui.set_editor_settings({
          ...ws.stores.ui.editor_settings,
          autosave_enabled,
          autosave_delay_ms: 60_000,
        });
        const index = hold_index(ws);
        const moved = move(ws);
        await index.is_asked();
        await ws.settle();
        ws.type_in_visual_pane("two ");

        const is_open = await ends_soon(ws.open("other.md"));
        index.release();
        await moved;
        await ws.settle();

        expect(is_open).toBe(true);
        await ws.open(new_path);
        if (!autosave_enabled) await press_save(ws);
        expect(disk.text(new_path)).toContain("two ");
        expect(ws.visual_text()).toContain("two ");
      },
    );
  },
);

it("a rename stays a rename when the index gives an error", async () => {
  const { ws, disk } = await workspace_on("a.md");
  vi.spyOn(ws.ports.index, "rename_note_path").mockRejectedValue(
    new Error("disk is full"),
  );
  ws.type_in_visual_pane("one ");

  await rename_note(ws);
  await press_save(ws);

  expect(disk.text("new.md")).toContain("one ");
  expect(ws.stores.notes.notes.map(({ path }) => path)).toContain("new.md");
  expect(ws.stores.tab.active_tab).toMatchObject({ note_path: "new.md" });
  expect(ws.stores.ui.rename_note_dialog.open).toBe(false);
});

it("a new note at the old name keeps its own tab when the rename ends", async () => {
  const { ws } = await workspace_on("a.md");
  const index = hold_index(ws);
  const moved = rename_note(ws);
  await index.is_asked();
  await ws.settle();
  await ws.ports.notes.write_note(
    create_test_vault().id,
    as_note_path("a.md"),
    "second" as never,
  );
  await ws.open("a.md");

  index.release();
  await moved;
  await ws.settle();

  const paths = ws.stores.tab.tabs.map((tab) =>
    tab.kind === "note" ? tab.note_path : tab.kind,
  );
  expect(paths.sort()).toEqual(["a.md", "new.md"]);
});

function hold_format(ws: NoteWorkspace) {
  const { release, released } = deferred();
  const format = vi.fn<FormatOnSaveHook["format"]>(async () => {
    await released;
    return null;
  });
  Object.assign(ws.app.services.note, { format_on_save: { format } });
  return {
    release,
    started: () =>
      vi.waitFor(() => {
        if (format.mock.calls.length === 0) throw new Error("no format");
      }),
  };
}

describe.each(MOVES)(
  "%s during a save of the note",
  (_name, old_path, new_path, move) => {
    it("the save writes to the new path after the format", async () => {
      const { ws, disk } = await workspace_on(old_path);
      ws.type_in_visual_pane("mine ");
      const format = hold_format(ws);
      const saved = ws.app.services.note.save_note(null, true, "active");
      await format.started();
      await move(ws);
      ws.type_in_visual_pane("late ");
      format.release();

      expect((await saved).status).toBe("saved");
      await press_save(ws);
      expect(disk.text(new_path)).toContain("late mine ");
      expect(disk.text(old_path)).toBeNull();
      expect(ws.stores.editor.open_note?.is_dirty).toBe(false);
      expect(toast.error).not.toHaveBeenCalled();
      expect(toast.warning).not.toHaveBeenCalled();
    });
  },
);

it("a rename waits for a write that runs, and the next save is no conflict", async () => {
  const { ws, disk } = await workspace_on("a.md");
  const write = ws.ports.notes.write_and_index_note.bind(ws.ports.notes);
  const { release, released } = deferred();
  const held = vi.fn<typeof write>(async (...args) => {
    const result = await write(...args);
    await released;
    return result;
  });
  ws.ports.notes.write_and_index_note = held;
  ws.type_in_visual_pane("one ");
  const saved = press_save(ws);
  await vi.waitFor(() => {
    expect(held).toHaveBeenCalled();
  });

  const { note } = ws.app.services;
  const meta = ws.stores.notes.notes.find(({ path }) => path === "a.md");
  if (!meta) throw new Error("no note");
  const moved = note.rename_note(meta, as_note_path("new.md"), false);
  await ws.settle();
  expect(disk.paths()).toContain("a.md");
  release();
  await Promise.all([saved, moved]);
  expect(ws.stores.editor.open_note?.is_dirty).toBe(false);
  ws.type_in_visual_pane("two ");
  await press_save(ws);

  expect(disk.text("new.md")).toBe("two one a text\n");
  expect(toast.error).not.toHaveBeenCalled();
  expect(toast.warning).not.toHaveBeenCalled();
});

it("a conflict of a note that no longer shows gives a message", async () => {
  const { ws, disk } = await workspace_on("a.md");
  ws.type_in_visual_pane("mine ");
  const format = hold_format(ws);
  const saved = press_save(ws);
  await format.started();
  disk.write_from_outside("a.md", "from outside\n");
  await ws.open("other.md");

  format.release();
  await saved;

  expect(disk.text("a.md")).toBe("from outside\n");
  expect(toast.error).toHaveBeenCalledWith(
    "Couldn't save a",
    expect.anything(),
  );
});

describe("Ctrl+S in the side pane while its note moves", () => {
  it("writes the side note when the focus goes to the main pane", async () => {
    const { ws, disk } = await workspace_on("other.md");
    await ws.show_side_pane();
    await ws.run(ACTION_IDS.tab_open_to_side, "a.md");
    await ws.settle();
    const view = await ws.side_view();
    ws.stores.tab.set_active_pane("secondary");
    const rename_file = ws.ports.notes.rename_note.bind(ws.ports.notes);
    const { release, released } = deferred();
    const rename = vi.fn<typeof rename_file>(async (...args) => {
      await rename_file(...args);
      await released;
    });
    ws.ports.notes.rename_note = rename;
    const moved = rename_note(ws);
    await vi.waitFor(() => {
      expect(rename).toHaveBeenCalled();
    });
    view.dispatch(view.state.tr.insertText("side ", 1));

    const saved = press_save(ws);
    await ws.settle();
    ws.stores.tab.set_active_pane("primary");
    release();
    await Promise.all([moved, saved]);

    expect(disk.text("new.md")).toBe("side a text\n");
    expect(disk.text("other.md")).toBe("other text\n");
    expect(toast.error).not.toHaveBeenCalled();
  });
});
