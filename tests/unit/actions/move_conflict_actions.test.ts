import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_note_actions } from "$lib/features/note/application/note_actions";
import { register_folder_actions } from "$lib/features/folder/application/folder_actions";
import { EditorService } from "$lib/features/editor/application/editor_service";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { OutlineStore } from "$lib/features/outline";
import { toast } from "$lib/shared/ui/toast";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import type { MoveItem, MoveItemResult } from "$lib/shared/types/filetree";
import {
  as_markdown_text,
  as_note_path,
  type NotePath,
} from "$lib/shared/types/ids";
import {
  create_rename_services,
  create_vault_fixture,
  editor_callbacks,
  note_meta,
} from "../helpers/open_note_rename_harness";

vi.mock("$lib/shared/ui/toast", () => {
  const toast_mock = Object.assign(vi.fn(), {
    error: vi.fn(),
    success: vi.fn(),
    warning: vi.fn(),
    info: vi.fn(),
    dismiss: vi.fn(),
  });
  return { toast: toast_mock };
});

const SOURCE = as_note_path("docs/a.md");
const TARGET = as_note_path("archive/a.md");
const NOTE_ITEM: MoveItem = { path: SOURCE, is_folder: false };
const FOLDER_ITEM: MoveItem = { path: "docs", is_folder: true };

function setup(paths: string[], folders: string[]) {
  const fixture = create_vault_fixture();
  const port = fixture.notes_port;
  const vault_id = fixture.vault_store.vault?.id;
  if (!vault_id) throw new Error("fixture has no vault");
  const notes = paths.map(note_meta);
  port._mock_notes.set(vault_id, notes);
  port._mock_folders.set(vault_id, folders);
  fixture.notes_store.set_notes(notes);
  for (const folder of folders) fixture.notes_store.add_folder_path(folder);

  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    vault: fixture.vault_store,
    notes: fixture.notes_store,
    editor: new EditorStore(),
    op: new OpStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    assistant_proposals: new AssistantProposalStore(),
    git: new GitStore(),
    outline: new OutlineStore(),
  };
  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });
  const services = create_rename_services({
    fixture,
    editor_store: stores.editor,
    editor_service: new EditorService(
      create_prosemirror_editor_port(),
      fixture.vault_store,
      stores.editor,
      new OpStore(),
      editor_callbacks,
    ),
    tab_store: stores.tab,
  });
  const input = {
    registry,
    stores,
    services: {
      note: services.note_service,
      folder: services.folder_service,
      editor: { is_mounted: () => true },
      tab: { clear_conflict: vi.fn(), mark_conflict: vi.fn() },
    } as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  } as never;
  register_note_actions(input);
  register_folder_actions(input);

  const events: string[] = [];
  const write_note = port.write_note.bind(port);
  port.write_note = (...args) => {
    events.push(`write ${args[1]}`);
    return write_note(...args);
  };
  const move_items = vi.fn<typeof port.move_items>();
  port.move_items = (...args) => {
    events.push("move");
    return move_items(...args);
  };
  const index = fixture.index_port;
  vi.spyOn(index, "remove_note").mockImplementation((_vault, path) => {
    events.push(`unindex ${path}`);
    return Promise.resolve();
  });
  vi.spyOn(index, "remove_notes_by_prefix").mockImplementation(
    (_vault, prefix) => {
      events.push(`unindex ${prefix}`);
      return Promise.resolve();
    },
  );
  vi.spyOn(index, "rename_note_path").mockImplementation((_vault, from) => {
    events.push(`reindex ${from}`);
    return Promise.resolve();
  });
  vi.spyOn(index, "rename_folder_paths").mockImplementation((_vault, from) => {
    events.push(`reindex ${from}`);
    return Promise.resolve();
  });

  return {
    registry,
    stores,
    port,
    index,
    events,
    move_items,
    note_paths: () => stores.notes.notes.map((note) => note.path),
    tab_paths: () =>
      stores.tab.tabs.map((tab) =>
        tab.kind === "note" ? tab.note_path : tab.id,
      ),
  };
}

type Ctx = ReturnType<typeof setup>;

function moved(
  item: MoveItem,
  new_path: string,
  replaced_trash_id: string | null = null,
): MoveItemResult {
  return {
    path: item.path,
    new_path,
    success: true,
    error: null,
    target_exists: false,
    replaced_trash_id,
  };
}

function refused(item: MoveItem, new_path: string): MoveItemResult {
  return {
    path: item.path,
    new_path,
    success: false,
    error: "cannot replace a folder that contains the moved item",
    target_exists: false,
    replaced_trash_id: null,
  };
}

function blocked(item: MoveItem, new_path: string): MoveItemResult {
  return {
    ...refused(item, new_path),
    error: "target already exists",
    target_exists: true,
  };
}

async function open_conflict_dialog(ctx: Ctx, item: MoveItem) {
  await ctx.registry.execute(ACTION_IDS.filetree_move_items, {
    items: [item],
    target_folder: "archive",
    overwrite: false,
  });
  expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(true);
  expect(ctx.move_items).not.toHaveBeenCalled();
}

function open_dirty_note(ctx: Ctx, path: NotePath) {
  ctx.stores.tab.open_tab(path, "a");
  ctx.stores.editor.set_open_note({
    meta: note_meta(path),
    markdown: as_markdown_text(`unsaved ${path}`),
    buffer_id: path,
    is_dirty: true,
  });
  ctx.stores.tab.set_dirty(path, true);
}

function note_ctx() {
  return setup([SOURCE, TARGET, "other.md"], ["docs", "archive"]);
}

function undo_action() {
  const options = vi.mocked(toast).mock.calls.at(-1)?.[1] as unknown as {
    action: { label: string; onClick: () => void };
  };
  return options.action;
}

describe("replace on a move conflict", () => {
  beforeEach(() => {
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.success).mockClear();
  });

  it("offers Undo that restores the replaced note through the trash", async () => {
    const ctx = note_ctx();
    ctx.stores.notes.set_starred_paths([TARGET]);
    ctx.move_items.mockResolvedValue([moved(NOTE_ITEM, TARGET, "trash-1")]);
    const restore = vi
      .spyOn(ctx.port, "restore_trashed_entry")
      .mockResolvedValue({
        path: "archive/a-2.md",
        is_dir: false,
        note_paths: ["archive/a-2.md"],
      });

    await open_conflict_dialog(ctx, NOTE_ITEM);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.move_items.mock.calls[0]?.[3]).toBe("replace");
    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(false);
    expect(ctx.note_paths()).toEqual([TARGET, "other.md"]);
    expect(ctx.stores.notes.starred_paths).toEqual([]);
    expect(vi.mocked(toast).mock.calls.at(-1)?.[0]).toBe(
      "Moved the replaced a to the trash",
    );
    expect(undo_action().label).toBe("Undo");

    undo_action().onClick();
    await vi.waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith(
        "Restored as a-2 because a already exists",
      );
    });

    expect(restore.mock.calls[0]?.[1]).toBe("trash-1");
    expect(ctx.note_paths()).toEqual(["archive/a-2.md", TARGET, "other.md"]);
    expect(ctx.stores.notes.starred_paths).toEqual(["archive/a-2.md"]);
  });

  it("removes every note of a replaced folder and restores them on Undo", async () => {
    const ctx = setup(
      ["docs/new.md", "archive/docs/old.md", "archive/docs/deep/older.md"],
      ["docs", "archive", "archive/docs", "archive/docs/deep"],
    );
    ctx.move_items.mockResolvedValue([
      moved(FOLDER_ITEM, "archive/docs", "trash-1"),
    ]);
    vi.spyOn(ctx.port, "restore_trashed_entry").mockResolvedValue({
      path: "archive/docs-2",
      is_dir: true,
      note_paths: [],
    });

    await open_conflict_dialog(ctx, FOLDER_ITEM);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.note_paths()).toEqual(["archive/docs/new.md"]);
    expect(ctx.events).toEqual([
      "move",
      "unindex archive/docs/",
      "reindex docs/",
    ]);

    undo_action().onClick();
    await vi.waitFor(() => {
      expect(ctx.note_paths()).toEqual([
        "archive/docs-2/deep/older.md",
        "archive/docs-2/old.md",
        "archive/docs/new.md",
      ]);
    });
  });

  it("writes unsaved edits of the target, closes its tab, then moves", async () => {
    const ctx = note_ctx();
    open_dirty_note(ctx, TARGET);
    let tabs_at_move: string[] = [];
    let open_note_at_move: string | null = null;
    ctx.move_items.mockImplementation(() => {
      tabs_at_move = ctx.tab_paths();
      open_note_at_move = ctx.stores.editor.open_note?.meta.path ?? null;
      return Promise.resolve([moved(NOTE_ITEM, TARGET, "trash-1")]);
    });

    await open_conflict_dialog(ctx, NOTE_ITEM);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.events).toEqual([
      `write ${TARGET}`,
      "move",
      `unindex ${TARGET}`,
      `reindex ${SOURCE}`,
    ]);
    expect(tabs_at_move).toEqual([]);
    expect(open_note_at_move).toBeNull();
    expect(ctx.stores.editor.open_note).toBeNull();
  });

  it("moves nothing when the unsaved edits of the target cannot be saved", async () => {
    const ctx = note_ctx();
    open_dirty_note(ctx, TARGET);
    ctx.port.write_note = () => Promise.reject(new Error("disk full"));

    await open_conflict_dialog(ctx, NOTE_ITEM);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.move_items).not.toHaveBeenCalled();
    expect(ctx.tab_paths()).toEqual([TARGET]);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });

  it("shows an error and reopens the target tab when the replace is refused", async () => {
    const ctx = note_ctx();
    ctx.stores.tab.open_tab(TARGET, "a");
    ctx.move_items.mockResolvedValue([refused(NOTE_ITEM, TARGET)]);

    await open_conflict_dialog(ctx, NOTE_ITEM);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
      "Couldn't move a.md",
    );
    expect(toast).not.toHaveBeenCalled();
    expect(ctx.tab_paths()).toEqual([TARGET]);
    expect(ctx.note_paths()).toEqual([TARGET, SOURCE, "other.md"]);
    expect(ctx.stores.notes.deleted_items).toEqual([]);
  });

  it("shows an error and reopens the target tab when the whole move fails", async () => {
    const ctx = note_ctx();
    ctx.stores.tab.open_tab(TARGET, "a");
    ctx.move_items.mockRejectedValue(new Error("vault not found"));

    await open_conflict_dialog(ctx, NOTE_ITEM);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(ctx.tab_paths()).toEqual([TARGET]);
  });

  it.each(["remove_note", "rename_note_path"] as const)(
    "reports the move and offers Undo when the index call %s fails",
    async (method) => {
      const ctx = note_ctx();
      ctx.stores.tab.open_tab(SOURCE, "a");
      ctx.stores.tab.open_tab(TARGET, "a");
      vi.spyOn(ctx.index, method).mockRejectedValue(new Error("index locked"));
      ctx.move_items.mockResolvedValue([moved(NOTE_ITEM, TARGET, "trash-1")]);

      await open_conflict_dialog(ctx, NOTE_ITEM);
      await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

      expect(toast.error).not.toHaveBeenCalled();
      expect(undo_action().label).toBe("Undo");
      expect(ctx.note_paths()).toEqual([TARGET, "other.md"]);
      expect(ctx.tab_paths()).toEqual([TARGET]);
    },
  );

  it("reopens the tab of a refused target when another target is replaced", async () => {
    const ctx = setup(
      ["docs/a.md", "docs/b.md", "archive/a.md", "archive/b.md"],
      ["docs", "archive"],
    );
    const item_b: MoveItem = { path: "docs/b.md", is_folder: false };
    ctx.stores.tab.open_tab(as_note_path("archive/b.md"), "b");
    ctx.stores.tab.open_tab(TARGET, "a");
    ctx.stores.tab.pin_tab(TARGET);
    ctx.move_items.mockResolvedValue([
      refused(NOTE_ITEM, TARGET),
      moved(item_b, "archive/b.md", "trash-1"),
    ]);

    await ctx.registry.execute(ACTION_IDS.filetree_move_items, {
      items: [NOTE_ITEM, item_b],
      target_folder: "archive",
      overwrite: true,
    });

    expect(ctx.tab_paths()).toEqual([TARGET]);
    expect(ctx.stores.tab.active_tab?.id).toBe(TARGET);
    expect(ctx.stores.tab.active_tab?.is_pinned).toBe(true);
  });

  it("keeps the active tab when it reopens the tab of a refused target", async () => {
    const ctx = setup(
      ["docs/a.md", "docs/b.md", "archive/a.md"],
      ["docs", "archive"],
    );
    const item_b: MoveItem = { path: "docs/b.md", is_folder: false };
    ctx.stores.tab.open_tab(TARGET, "a");
    ctx.stores.tab.open_tab(as_note_path("docs/b.md"), "b");
    ctx.move_items.mockResolvedValue([
      refused(NOTE_ITEM, TARGET),
      moved(item_b, "archive/b.md"),
    ]);

    await ctx.registry.execute(ACTION_IDS.filetree_move_items, {
      items: [NOTE_ITEM, item_b],
      target_folder: "archive",
      overwrite: true,
    });

    expect(ctx.tab_paths().toSorted()).toEqual([TARGET, "archive/b.md"]);
    expect(ctx.stores.tab.active_tab?.id).toBe("archive/b.md");
  });

  it("reopens a note that left a refused target folder at its new path", async () => {
    const ctx = setup(["foo/bar.md", "a/foo/new.md"], ["foo", "a", "a/foo"]);
    const folder: MoveItem = { path: "a/foo", is_folder: true };
    const note: MoveItem = { path: "foo/bar.md", is_folder: false };
    ctx.stores.tab.open_tab(as_note_path("foo/bar.md"), "bar");
    ctx.move_items.mockResolvedValue([
      refused(folder, "foo"),
      moved(note, "bar.md"),
    ]);

    await ctx.registry.execute(ACTION_IDS.filetree_move_items, {
      items: [folder, note],
      target_folder: "",
      overwrite: true,
    });

    expect(ctx.tab_paths()).toEqual(["bar.md"]);
  });

  it("removes the replaced note when its name differs only in case", async () => {
    const ctx = setup(["docs/A.md", TARGET], ["docs", "archive"]);
    const item: MoveItem = { path: "docs/A.md", is_folder: false };
    ctx.stores.notes.set_starred_paths([TARGET]);
    ctx.move_items.mockResolvedValue([moved(item, "archive/A.md", "trash-1")]);
    vi.spyOn(ctx.port, "restore_trashed_entry").mockResolvedValue({
      path: "archive/A-2.md",
      is_dir: false,
      note_paths: ["archive/A-2.md"],
    });

    await open_conflict_dialog(ctx, item);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.note_paths()).toEqual(["archive/A.md"]);
    expect(ctx.events).toContain(`unindex ${TARGET}`);

    undo_action().onClick();
    await vi.waitFor(() => {
      expect(ctx.note_paths()).toEqual(["archive/A-2.md", "archive/A.md"]);
    });
    expect(ctx.stores.notes.starred_paths).toEqual(["archive/A-2.md"]);
  });
});

describe("keep both on a move conflict", () => {
  beforeEach(() => {
    vi.mocked(toast).mockClear();
  });

  it("uses the suffixed path from the disk for the store, the tab and the index", async () => {
    const ctx = note_ctx();
    ctx.stores.tab.open_tab(SOURCE, "a");
    ctx.move_items.mockResolvedValue([moved(NOTE_ITEM, "archive/a-2.md")]);

    await open_conflict_dialog(ctx, NOTE_ITEM);
    await ctx.registry.execute(ACTION_IDS.filetree_keep_both_move_conflicts);

    expect(ctx.move_items.mock.calls[0]?.[3]).toBe("keep_both");
    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(false);
    expect(ctx.note_paths()).toEqual(["archive/a-2.md", TARGET, "other.md"]);
    expect(ctx.tab_paths()).toEqual(["archive/a-2.md"]);
    expect(ctx.events).toEqual(["move", `reindex ${SOURCE}`]);
    expect(toast).not.toHaveBeenCalled();
  });

  it("does nothing when the dialog is closed", async () => {
    const ctx = note_ctx();

    await ctx.registry.execute(ACTION_IDS.filetree_keep_both_move_conflicts);

    expect(ctx.move_items).not.toHaveBeenCalled();
  });
});

describe("move into a folder that the tree did not load", () => {
  const OTHER_ITEM: MoveItem = { path: "other.md", is_folder: false };

  beforeEach(() => {
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  function unloaded_ctx() {
    return setup([SOURCE, "other.md"], ["docs", "archive"]);
  }

  async function move_to_archive(ctx: Ctx, items: MoveItem[]) {
    await ctx.registry.execute(ACTION_IDS.filetree_move_items, {
      items,
      target_folder: "archive",
      overwrite: false,
    });
  }

  it.each([
    ["note", NOTE_ITEM, TARGET],
    ["folder", FOLDER_ITEM, "archive/docs"],
    ["PDF", { path: "docs/paper.pdf", is_folder: false }, "archive/paper.pdf"],
  ] as const)(
    "opens the conflict dialog for a %s that the disk refuses",
    async (_kind, item, new_path) => {
      const ctx = unloaded_ctx();
      ctx.move_items.mockResolvedValue([blocked(item, new_path)]);

      await move_to_archive(ctx, [item]);

      expect(ctx.move_items.mock.calls[0]?.[3]).toBe("fail");
      expect(ctx.stores.ui.filetree_move_conflict_dialog).toEqual({
        open: true,
        target_folder: "archive",
        items: [item],
        conflicts: [
          { path: item.path, new_path, error: "target already exists" },
        ],
      });
      expect(toast.error).not.toHaveBeenCalled();
      expect(ctx.note_paths()).toEqual([SOURCE, "other.md"]);
    },
  );

  it("keeps the moved items and replaces only the refused item", async () => {
    const ctx = unloaded_ctx();
    ctx.move_items.mockResolvedValueOnce([
      blocked(NOTE_ITEM, TARGET),
      moved(OTHER_ITEM, "archive/other.md"),
    ]);
    ctx.move_items.mockResolvedValueOnce([moved(NOTE_ITEM, TARGET, "trash-1")]);

    await move_to_archive(ctx, [NOTE_ITEM, OTHER_ITEM]);

    expect(ctx.note_paths().toSorted()).toEqual(["archive/other.md", SOURCE]);
    expect(ctx.stores.ui.filetree_move_conflict_dialog.items).toEqual([
      NOTE_ITEM,
    ]);

    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.move_items.mock.calls[1]?.slice(1)).toEqual([
      [NOTE_ITEM],
      "archive",
      "replace",
    ]);
    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(false);
    expect(ctx.note_paths().toSorted()).toEqual([TARGET, "archive/other.md"]);
    expect(vi.mocked(toast).mock.calls.at(-1)?.[0]).toBe(
      "Moved the replaced a to the trash",
    );
    expect(undo_action().label).toBe("Undo");
  });

  it("keeps both when the user selects it for a refused item", async () => {
    const ctx = unloaded_ctx();
    ctx.move_items.mockResolvedValueOnce([blocked(NOTE_ITEM, TARGET)]);
    ctx.move_items.mockResolvedValueOnce([moved(NOTE_ITEM, "archive/a-2.md")]);

    await move_to_archive(ctx, [NOTE_ITEM]);
    await ctx.registry.execute(ACTION_IDS.filetree_keep_both_move_conflicts);

    expect(ctx.move_items.mock.calls[1]?.[3]).toBe("keep_both");
    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(false);
    expect(ctx.note_paths()).toEqual(["archive/a-2.md", "other.md"]);
  });

  it("closes the dialog with no second move when the user skips the refused item", async () => {
    const ctx = unloaded_ctx();
    ctx.move_items.mockResolvedValueOnce([
      blocked(NOTE_ITEM, TARGET),
      moved(OTHER_ITEM, "archive/other.md"),
    ]);

    await move_to_archive(ctx, [NOTE_ITEM, OTHER_ITEM]);
    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(true);
    await ctx.registry.execute(ACTION_IDS.filetree_skip_move_conflicts);

    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(false);
    expect(ctx.move_items).toHaveBeenCalledTimes(1);
  });

  it("shows an error and no dialog for a refusal with another cause", async () => {
    const ctx = unloaded_ctx();
    ctx.move_items.mockResolvedValue([refused(NOTE_ITEM, TARGET)]);

    await move_to_archive(ctx, [NOTE_ITEM]);

    expect(vi.mocked(toast.error).mock.calls.map(([title]) => title)).toEqual([
      "Couldn't move a.md",
    ]);
    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(false);
  });

  it("separates the conflicts from the other refusals of one move", async () => {
    const ctx = unloaded_ctx();
    ctx.move_items.mockResolvedValue([
      blocked(NOTE_ITEM, TARGET),
      refused(OTHER_ITEM, "archive/other.md"),
    ]);

    await move_to_archive(ctx, [NOTE_ITEM, OTHER_ITEM]);

    expect(vi.mocked(toast.error).mock.calls.map(([title]) => title)).toEqual([
      "Couldn't move other.md",
    ]);
    expect(ctx.stores.ui.filetree_move_conflict_dialog.items).toEqual([
      NOTE_ITEM,
    ]);
  });

  it("shows an error when the whole move fails", async () => {
    const ctx = unloaded_ctx();
    ctx.move_items.mockRejectedValue(new Error("target is not a directory"));

    await move_to_archive(ctx, [NOTE_ITEM]);

    expect(vi.mocked(toast.error).mock.calls.map(([title]) => title)).toEqual([
      "Couldn't move the items",
    ]);
  });
});

describe("replace when the dialog does not list each conflict", () => {
  const PDF_ITEM: MoveItem = { path: "docs/paper.pdf", is_folder: false };
  const PDF_TARGET = "archive/paper.pdf";

  beforeEach(() => {
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
  });

  async function drop_both(ctx: Ctx) {
    await ctx.registry.execute(ACTION_IDS.filetree_move_items, {
      items: [NOTE_ITEM, PDF_ITEM],
      target_folder: "archive",
      overwrite: false,
    });
    expect(
      ctx.stores.ui.filetree_move_conflict_dialog.conflicts.map(
        (entry) => entry.path,
      ),
    ).toEqual([SOURCE]);
  }

  it("asks again before it replaces a target that the dialog did not list", async () => {
    const ctx = note_ctx();
    ctx.move_items.mockResolvedValueOnce([blocked(PDF_ITEM, PDF_TARGET)]);

    await drop_both(ctx);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.move_items.mock.calls.map((call) => call.slice(1))).toEqual([
      [[PDF_ITEM], "archive", "fail"],
    ]);
    const dialog = ctx.stores.ui.filetree_move_conflict_dialog;
    expect(dialog.open).toBe(true);
    expect(dialog.items).toEqual([NOTE_ITEM, PDF_ITEM]);
    expect(dialog.conflicts.map((entry) => entry.new_path)).toEqual([
      TARGET,
      PDF_TARGET,
    ]);

    ctx.move_items.mockResolvedValueOnce([
      moved(NOTE_ITEM, TARGET, "trash-1"),
      moved(PDF_ITEM, PDF_TARGET, "trash-2"),
    ]);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.move_items.mock.calls[1]?.slice(1)).toEqual([
      [NOTE_ITEM, PDF_ITEM],
      "archive",
      "replace",
    ]);
    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(false);
  });

  it("moves the unlisted items and replaces only the listed target", async () => {
    const ctx = note_ctx();
    ctx.move_items.mockResolvedValueOnce([moved(PDF_ITEM, PDF_TARGET)]);
    ctx.move_items.mockResolvedValueOnce([moved(NOTE_ITEM, TARGET, "trash-1")]);

    await drop_both(ctx);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.move_items.mock.calls.map((call) => call.slice(1))).toEqual([
      [[PDF_ITEM], "archive", "fail"],
      [[NOTE_ITEM], "archive", "replace"],
    ]);
    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(false);
  });

  it("replaces nothing when an unlisted item fails for another cause", async () => {
    const ctx = note_ctx();
    ctx.move_items.mockResolvedValueOnce([refused(PDF_ITEM, PDF_TARGET)]);

    await drop_both(ctx);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.move_items).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledTimes(1);
    const dialog = ctx.stores.ui.filetree_move_conflict_dialog;
    expect(dialog.open).toBe(true);
    expect(dialog.items).toEqual([NOTE_ITEM]);
  });

  it("replaces nothing when the move of the unlisted items fails as a whole", async () => {
    const ctx = note_ctx();
    ctx.move_items.mockRejectedValueOnce(new Error("vault not found"));

    await drop_both(ctx);
    await ctx.registry.execute(ACTION_IDS.filetree_confirm_move_overwrite);

    expect(ctx.move_items).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(ctx.stores.ui.filetree_move_conflict_dialog.items).toEqual([
      NOTE_ITEM,
      PDF_ITEM,
    ]);
  });
});

describe("undo of a move", () => {
  const OTHER_ITEM: MoveItem = { path: "other.md", is_folder: false };

  beforeEach(() => {
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.success).mockClear();
  });

  function plain_ctx() {
    return setup([SOURCE, "other.md"], ["docs", "archive"]);
  }

  async function move(ctx: Ctx, items: MoveItem[], target_folder = "archive") {
    await ctx.registry.execute(ACTION_IDS.filetree_move_items, {
      items,
      target_folder,
      overwrite: false,
    });
  }

  const messages = () => vi.mocked(toast).mock.calls.map(([title]) => title);
  const calls = (ctx: Ctx) =>
    ctx.move_items.mock.calls.map((call) => call.slice(1));

  it("names the item and the folder, and moves the note back with its tab", async () => {
    const ctx = plain_ctx();
    ctx.stores.tab.open_tab(SOURCE, "a");
    ctx.move_items.mockResolvedValueOnce([moved(NOTE_ITEM, TARGET)]);

    await move(ctx, [NOTE_ITEM]);

    expect(messages()).toEqual(["Moved a to archive"]);
    expect(undo_action().label).toBe("Undo");
    expect(ctx.tab_paths()).toEqual([TARGET]);

    ctx.move_items.mockResolvedValueOnce([
      moved({ path: TARGET, is_folder: false }, SOURCE),
    ]);
    undo_action().onClick();
    await vi.waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Moved a back");
    });

    expect(calls(ctx)[1]).toEqual([
      [{ path: TARGET, is_folder: false }],
      "docs",
      "fail",
    ]);
    expect(ctx.note_paths().toSorted()).toEqual([SOURCE, "other.md"]);
    expect(ctx.tab_paths()).toEqual([SOURCE]);
    expect(messages()).toHaveLength(1);
  });

  it("returns each item to its own folder", async () => {
    const ctx = plain_ctx();
    ctx.move_items.mockResolvedValueOnce([
      moved(NOTE_ITEM, TARGET),
      moved(OTHER_ITEM, "archive/other.md"),
    ]);

    await move(ctx, [NOTE_ITEM, OTHER_ITEM]);
    expect(messages()).toEqual(["Moved 2 items to archive"]);

    ctx.move_items.mockResolvedValueOnce([
      moved({ path: TARGET, is_folder: false }, SOURCE),
    ]);
    ctx.move_items.mockResolvedValueOnce([
      moved({ path: "archive/other.md", is_folder: false }, "other.md"),
    ]);
    undo_action().onClick();
    await vi.waitFor(() => {
      expect(toast.success).toHaveBeenCalledWith("Moved 2 items back");
    });

    expect(calls(ctx).slice(1)).toEqual([
      [[{ path: TARGET, is_folder: false }], "docs", "fail"],
      [[{ path: "archive/other.md", is_folder: false }], "", "fail"],
    ]);
  });

  it("moves a folder to the vault root and back", async () => {
    const ctx = setup(["archive/old/a.md"], ["archive", "archive/old"]);
    const folder: MoveItem = { path: "archive/old", is_folder: true };
    ctx.move_items.mockResolvedValueOnce([moved(folder, "old")]);

    await move(ctx, [folder], "");
    expect(messages()).toEqual(["Moved old to the vault root"]);
    expect(ctx.note_paths()).toEqual(["old/a.md"]);

    ctx.move_items.mockResolvedValueOnce([
      moved({ path: "old", is_folder: true }, "archive/old"),
    ]);
    undo_action().onClick();
    await vi.waitFor(() => {
      expect(ctx.note_paths()).toEqual(["archive/old/a.md"]);
    });
  });

  it("writes unsaved edits before it moves the note back", async () => {
    const ctx = plain_ctx();
    ctx.move_items.mockResolvedValueOnce([moved(NOTE_ITEM, TARGET)]);
    await move(ctx, [NOTE_ITEM]);
    open_dirty_note(ctx, TARGET);
    ctx.events.length = 0;

    ctx.move_items.mockResolvedValueOnce([
      moved({ path: TARGET, is_folder: false }, SOURCE),
    ]);
    undo_action().onClick();
    await vi.waitFor(() => {
      expect(toast.success).toHaveBeenCalled();
    });

    expect(ctx.events.slice(0, 2)).toEqual([`write ${TARGET}`, "move"]);
  });

  it("shows an error and no dialog when the old place is occupied", async () => {
    const ctx = plain_ctx();
    ctx.move_items.mockResolvedValueOnce([moved(NOTE_ITEM, TARGET)]);
    await move(ctx, [NOTE_ITEM]);

    ctx.move_items.mockResolvedValueOnce([
      blocked({ path: TARGET, is_folder: false }, SOURCE),
    ]);
    undo_action().onClick();
    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(1);
    });

    expect(toast.success).not.toHaveBeenCalled();
    expect(ctx.stores.ui.filetree_move_conflict_dialog.open).toBe(false);
    expect(ctx.note_paths()).toContain(TARGET);
  });

  it("moves nothing after a change of vault", async () => {
    const ctx = plain_ctx();
    ctx.move_items.mockResolvedValueOnce([moved(NOTE_ITEM, TARGET)]);
    await move(ctx, [NOTE_ITEM]);
    const vault = ctx.stores.vault.vault;
    if (!vault) throw new Error("fixture has no vault");
    ctx.stores.vault.set_vault({ ...vault, id: "vault-other" as never });

    undo_action().onClick();
    await vi.waitFor(() => {
      expect(toast.error).toHaveBeenCalledTimes(1);
    });

    expect(ctx.move_items).toHaveBeenCalledTimes(1);
  });

  it("offers Undo only for the items that moved", async () => {
    const ctx = plain_ctx();
    ctx.move_items.mockResolvedValueOnce([
      refused(NOTE_ITEM, TARGET),
      moved(OTHER_ITEM, "archive/other.md"),
    ]);

    await move(ctx, [NOTE_ITEM, OTHER_ITEM]);

    expect(messages()).toEqual(["Moved other to archive"]);
    expect(toast.error).toHaveBeenCalledTimes(1);
  });
});
