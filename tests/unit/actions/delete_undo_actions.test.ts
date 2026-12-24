import { make_proposal } from "../helpers/assistant_proposal_fixtures";
import { proposal_path } from "$lib/features/assistant/types/proposal";
import { follow_moved_paths } from "$lib/features/assistant";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import {
  AssistantChatStore,
  AssistantSessionStore,
} from "$lib/features/assistant";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_note_actions } from "$lib/features/note/application/note_actions";
import { register_folder_actions } from "$lib/features/folder/application/folder_actions";
import { NoteService } from "$lib/features/note/application/note_service";
import { FolderService } from "$lib/features/folder/application/folder_service";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import {
  TabStore,
  pane_tab_id,
} from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { GraphStore } from "$lib/features/graph";
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { TaskStore } from "$lib/features/task/state/task_store.svelte";
import { OutlineStore } from "$lib/features/outline";
import { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import {
  as_markdown_text,
  as_note_path,
  type NotePath,
} from "$lib/shared/types/ids";
import type { NoteMeta } from "$lib/shared/types/note";
import type { EditorService } from "$lib/features/editor/application/editor_service";
import type { AssetsPort } from "$lib/features/note/ports";
import type { SecondaryEditorManager } from "$lib/features/tab/application/secondary_editor_manager.svelte";
import type { PathMove } from "$lib/features/assistant/domain/follow_moves";
import { toast } from "$lib/shared/ui/toast";
import {
  is_path_same_or_descendant,
  rebase_path,
} from "$lib/shared/utils/path";
import { create_test_vault } from "../helpers/test_fixtures";
import {
  create_mock_index_port,
  create_mock_notes_port,
} from "../helpers/mock_ports";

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

type UndoToastOptions = { action: { label: string; onClick: () => void } };

const ALPHA = as_note_path("docs/alpha.md");
const BETA = as_note_path("docs/beta.md");
const OTHER = as_note_path("other.md");
const ALPHA_2 = as_note_path("docs/alpha-2.md");

function note_meta(path: string): NoteMeta {
  const name = (path.split("/").pop() ?? path).replace(/\.md$/, "");
  return {
    id: as_note_path(path),
    path: as_note_path(path),
    name,
    title: name,
    blurb: "",
    mtime_ms: 100,
    ctime_ms: 0,
    size_bytes: 0,
    file_type: null,
  };
}

function setup() {
  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    vault: new VaultStore(),
    notes: new NotesStore(),
    editor: new EditorStore(),
    op: new OpStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    git: new GitStore(),
    graph: new GraphStore(),
    bases: new BasesStore(),
    task: new TaskStore(),
    outline: new OutlineStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    assistant_proposals: new AssistantProposalStore(),
  };
  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });
  const vault = create_test_vault();
  stores.vault.set_vault(vault);

  const notes_port = create_mock_notes_port();
  const index_port = create_mock_index_port();
  const all_notes = [note_meta(ALPHA), note_meta(BETA), note_meta(OTHER)];
  notes_port._mock_notes.set(vault.id, all_notes);
  notes_port._mock_folders.set(vault.id, ["docs"]);
  stores.notes.set_notes(all_notes);
  stores.notes.add_folder_path("docs");

  const editor_service = {
    flush: vi.fn().mockReturnValue(null),
    mark_clean: vi.fn(),
    rename_buffer: vi.fn(),
  } as unknown as EditorService;
  const secondary_store = new EditorStore();
  const secondary_editor_manager = {
    get_open_note: () => secondary_store.open_note,
    get_editor: () => editor_service,
    get_editor_store: () => secondary_store,
    propagate_mtime: (note_id: NotePath, mtime: number) => {
      if (secondary_store.open_note?.meta.id === note_id) {
        secondary_store.update_mtime(note_id, mtime);
      }
    },
  } as unknown as SecondaryEditorManager;

  const note_service = new NoteService(
    notes_port,
    index_port,
    {} as AssetsPort,
    stores.vault,
    stores.notes,
    stores.editor,
    stores.op,
    editor_service,
    () => 1,
    null,
    undefined,
    secondary_editor_manager,
  );
  vi.spyOn(note_service, "open_note").mockImplementation((note_path) => {
    stores.editor.set_open_note({
      meta: note_meta(note_path),
      markdown: as_markdown_text(""),
      buffer_id: note_path,
      is_dirty: false,
    });
    return Promise.resolve({ status: "opened", selected_folder_path: "" });
  });
  const folder_service = new FolderService(
    notes_port,
    index_port,
    stores.vault,
    stores.notes,
    stores.editor,
    stores.tab,
    stores.op,
    () => 1,
  );

  const chat = new AssistantChatStore(new AssistantSessionStore());
  chat.store.hydrate_summaries([], vault.id);

  const input = {
    registry,
    stores,
    chats_scoped_to: (path: string) => chat.chats_scoped_to(path),
    on_paths_moved: (
      moves: readonly PathMove[],
      chat_ids?: readonly string[],
    ) => {
      chat.move_scope_paths(moves, chat_ids);
    },
    services: {
      editor: { is_mounted: () => true },
      note: note_service,
      folder: folder_service,
      tab: { clear_conflict: vi.fn(), mark_conflict: vi.fn() },
    } as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  };
  register_note_actions(input);
  register_folder_actions(input);

  const vault_notes = () =>
    (notes_port._mock_notes.get(vault.id) ?? []).map((note) => note.path);
  const store_notes = () => stores.notes.notes.map((note) => note.path);
  const tab_ids = () => stores.tab.tabs.map((tab) => tab.id);

  return {
    registry,
    stores,
    chat,
    secondary_store,
    vault,
    notes_port,
    index_port,
    vault_notes,
    store_notes,
    tab_ids,
  };
}

type NotesPortMock = ReturnType<typeof create_mock_notes_port>;

function attach_disk(notes_port: NotesPortMock, paths: string[]) {
  const disk = new Map(paths.map((path) => [path, "on disk"]));
  const trashed = new Map<
    string,
    { root: string; files: Map<string, string> }
  >();
  const move_to_trash = (trash_id: string, root: string) => {
    const moved = new Map(
      [...disk].filter(([path]) => is_path_same_or_descendant(path, root)),
    );
    for (const path of moved.keys()) disk.delete(path);
    trashed.set(trash_id, { root, files: moved });
  };
  const write_note = notes_port.write_note.bind(notes_port);
  const delete_note = notes_port.delete_note.bind(notes_port);
  const delete_folder = notes_port.delete_folder.bind(notes_port);
  const restore_trashed_entry =
    notes_port.restore_trashed_entry.bind(notes_port);
  notes_port.write_note = async (vault_id, note_id, markdown, mtime) => {
    const mtime_ms = await write_note(vault_id, note_id, markdown, mtime);
    disk.set(note_id, markdown);
    return mtime_ms;
  };
  notes_port.delete_note = async (vault_id, note_id) => {
    const result = await delete_note(vault_id, note_id);
    move_to_trash(result.trash_id, note_id);
    return result;
  };
  notes_port.delete_folder = async (vault_id, folder_path) => {
    const result = await delete_folder(vault_id, folder_path);
    move_to_trash(result.trash_id, folder_path);
    return result;
  };
  notes_port.restore_trashed_entry = async (vault_id, trash_id) => {
    const result = await restore_trashed_entry(vault_id, trash_id);
    const entry = trashed.get(trash_id);
    for (const [path, markdown] of entry?.files ?? []) {
      disk.set(rebase_path(path, entry?.root ?? "", result.path), markdown);
    }
    trashed.delete(trash_id);
    return result;
  };
  return disk;
}

function occupy_note(
  ctx: ReturnType<typeof setup>,
  disk: Map<string, string>,
  path: NotePath,
) {
  const newer = note_meta(path);
  ctx.notes_port._mock_notes.set(ctx.vault.id, [
    ...(ctx.notes_port._mock_notes.get(ctx.vault.id) ?? []),
    newer,
  ]);
  ctx.stores.notes.set_notes([...ctx.stores.notes.notes, newer]);
  disk.set(path, "newer");
}

function edit_active_note(ctx: ReturnType<typeof setup>, path: NotePath) {
  ctx.stores.editor.set_open_note({
    meta: note_meta(path),
    markdown: as_markdown_text(`edited ${path}`),
    buffer_id: path,
    is_dirty: true,
  });
  ctx.stores.tab.set_dirty(path, true);
}

function edit_background_note(ctx: ReturnType<typeof setup>, path: NotePath) {
  ctx.stores.tab.set_cached_note(path, {
    meta: note_meta(path),
    markdown: as_markdown_text(`edited ${path}`),
    buffer_id: path,
    is_dirty: true,
  });
  ctx.stores.tab.set_dirty(path, true);
}

function edit_split_note(
  ctx: ReturnType<typeof setup>,
  path: NotePath,
  markdown = `split edit ${path}`,
) {
  ctx.secondary_store.set_open_note({
    meta: note_meta(path),
    markdown: as_markdown_text(markdown),
    buffer_id: path,
    is_dirty: true,
  });
}

function writes_to(ctx: ReturnType<typeof setup>, path: NotePath): string[] {
  return ctx.notes_port._calls.write_note
    .filter((call) => call.note_id === path)
    .map((call) => call.markdown);
}

function last_undo_toast(): { message: string; options: UndoToastOptions } {
  const call = vi.mocked(toast).mock.calls.at(-1);
  if (!call) throw new Error("no toast was shown");
  return {
    message: call[0] as string,
    options: call[1] as unknown as UndoToastOptions,
  };
}

async function flush_background_work() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("undoable delete", () => {
  beforeEach(() => {
    vi.mocked(toast).mockClear();
    vi.mocked(toast.error).mockClear();
    vi.mocked(toast.success).mockClear();
  });

  describe("a note", () => {
    it("is deleted without a confirm dialog and offers Undo in a toast", async () => {
      const ctx = setup();
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      ctx.stores.notes.set_starred_paths([ALPHA]);

      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );

      expect(ctx.vault_notes()).toEqual([BETA, OTHER]);
      expect(ctx.store_notes()).toEqual([BETA, OTHER]);
      expect(ctx.tab_ids()).toEqual([OTHER]);
      expect(ctx.stores.tab.active_tab_id).toBe(OTHER);
      expect(ctx.stores.editor.open_note?.meta.path).toBe(OTHER);
      expect(ctx.stores.notes.starred_paths).toEqual([]);
      expect(ctx.index_port._calls.remove_note).toEqual([
        { vault_id: ctx.vault.id, note_id: ALPHA },
      ]);
      const undo_toast = last_undo_toast();
      expect(undo_toast.message).toBe("Deleted alpha");
      expect(undo_toast.options.action.label).toBe("Undo");
    });

    it("comes back with its tab, star and index entry when the toast Undo is used", async () => {
      const ctx = setup();
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      ctx.stores.notes.set_starred_paths([ALPHA]);
      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );

      last_undo_toast().options.action.onClick();
      await flush_background_work();

      expect(ctx.vault_notes().sort()).toEqual([ALPHA, BETA, OTHER]);
      expect(ctx.store_notes()).toEqual([ALPHA, BETA, OTHER]);
      expect(ctx.tab_ids()).toEqual([OTHER, ALPHA]);
      expect(ctx.stores.tab.active_tab_id).toBe(ALPHA);
      expect(ctx.stores.editor.open_note?.meta.path).toBe(ALPHA);
      expect(ctx.stores.notes.starred_paths).toEqual([ALPHA]);
      expect(ctx.index_port._calls.sync_index_paths).toEqual([
        { vault_id: ctx.vault.id, changed_paths: [ALPHA], removed_paths: [] },
      ]);
      expect(ctx.stores.notes.deleted_items).toEqual([]);
      expect(toast.success).toHaveBeenCalledWith("Restored alpha");
    });

    it("restores the most recent delete first when undo runs without a target", async () => {
      const ctx = setup();
      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );
      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(BETA),
      );

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);
      expect(ctx.store_notes()).toEqual([BETA, OTHER]);

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);
      expect(ctx.store_notes()).toEqual([ALPHA, BETA, OTHER]);

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);
      expect(ctx.notes_port._calls.restore_trashed_entry).toHaveLength(2);
    });

    it("restores the file but leaves tabs alone when the user changed tabs since", async () => {
      const ctx = setup();
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );
      ctx.stores.tab.open_tab(BETA, "beta");

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);

      expect(ctx.store_notes()).toEqual([ALPHA, BETA, OTHER]);
      expect(ctx.tab_ids()).toEqual([OTHER, BETA]);
      expect(ctx.stores.tab.active_tab_id).toBe(BETA);
    });

    it("restores under a suffixed name with its tab and star when the original path is occupied", async () => {
      const ctx = setup();
      const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      ctx.stores.notes.set_starred_paths([ALPHA]);
      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );
      occupy_note(ctx, disk, ALPHA);

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);
      await flush_background_work();

      expect(toast.success).toHaveBeenCalledWith(
        "Restored as alpha-2 because alpha already exists",
      );
      expect(disk.get(ALPHA_2)).toBe("on disk");
      expect(disk.get(ALPHA)).toBe("newer");
      expect(ctx.store_notes()).toEqual([ALPHA_2, ALPHA, BETA, OTHER]);
      expect(
        ctx.stores.notes.notes.find((note) => note.path === ALPHA_2),
      ).toMatchObject({ id: ALPHA_2, name: "alpha-2", title: "alpha-2" });
      expect(ctx.tab_ids()).toEqual([OTHER, ALPHA_2]);
      expect(ctx.stores.tab.active_tab_id).toBe(ALPHA_2);
      expect(ctx.stores.editor.open_note?.meta.path).toBe(ALPHA_2);
      expect(ctx.stores.notes.starred_paths).toEqual([ALPHA_2]);
      expect(ctx.index_port._calls.sync_index_paths).toEqual([
        { vault_id: ctx.vault.id, changed_paths: [ALPHA_2], removed_paths: [] },
      ]);
      expect(ctx.stores.notes.deleted_items).toEqual([]);
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("reports a failed restore once and lets the next undo reach the older delete", async () => {
      const ctx = setup();
      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );
      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(BETA),
      );
      vi.spyOn(ctx.notes_port, "restore_trashed_entry").mockRejectedValueOnce(
        new Error("permission denied"),
      );

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);

      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't restore beta",
        expect.objectContaining({
          description: expect.stringContaining("permission denied") as string,
        }),
      );
      expect(ctx.stores.op.get("note.restore").status).toBe("error");
      expect(ctx.stores.notes.deleted_items.map((item) => item.path)).toEqual([
        ALPHA,
      ]);

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);

      expect(ctx.store_notes()).toEqual([ALPHA, OTHER]);
      expect(toast.success).toHaveBeenCalledWith("Restored alpha");
      expect(toast.error).toHaveBeenCalledTimes(1);
      expect(ctx.stores.notes.deleted_items).toEqual([]);
      expect(
        [...ctx.notes_port._mock_trash.values()].map((e) => e.path),
      ).toEqual([BETA]);
    });

    it("keeps the note, its tab and no undo entry when the delete fails", async () => {
      const ctx = setup();
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      ctx.notes_port.delete_note = vi
        .fn()
        .mockRejectedValue(new Error("permission denied"));

      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );

      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't delete alpha",
        expect.objectContaining({
          description:
            "permission denied — Check that Carbide is allowed to access this location.",
        }),
      );
      expect(toast).not.toHaveBeenCalled();
      expect(ctx.store_notes()).toEqual([ALPHA, BETA, OTHER]);
      expect(ctx.tab_ids()).toEqual([OTHER, ALPHA]);
      expect(ctx.stores.tab.active_tab_id).toBe(ALPHA);
      expect(ctx.stores.notes.deleted_items).toEqual([]);
    });
  });

  describe("several items of the file tree", () => {
    const delete_items = (ctx: ReturnType<typeof setup>, paths: string[]) =>
      ctx.registry.execute(
        ACTION_IDS.filetree_delete_items,
        paths.map((path) => ({ path, is_folder: !path.includes(".") })),
      );

    it("go to the trash with one message, and one Undo restores all", async () => {
      const ctx = setup();
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.notes.set_starred_paths([BETA]);

      await delete_items(ctx, [ALPHA, BETA, OTHER]);

      expect(ctx.vault_notes()).toEqual([]);
      expect(ctx.tab_ids()).toEqual([]);
      expect(vi.mocked(toast).mock.calls.map(([message]) => message)).toEqual([
        "Deleted 3 items",
      ]);

      const [, options] = vi.mocked(toast).mock.calls[0] as unknown as [
        string,
        { action: { onClick: () => void } },
      ];
      options.action.onClick();
      await vi.waitFor(() => {
        expect(toast.success).toHaveBeenCalledWith("Restored 3 items");
      });
      expect(ctx.vault_notes().sort()).toEqual([ALPHA, BETA, OTHER]);
      expect(ctx.tab_ids()).toEqual([ALPHA, OTHER]);
      expect(ctx.stores.tab.active_tab_id).toBe(OTHER);
      expect(ctx.stores.notes.starred_paths).toEqual([BETA]);
      expect(ctx.stores.notes.deleted_items).toEqual([]);
    });

    it("are one step for the Undo Delete command, also past the limit of the list", async () => {
      const ctx = setup();
      const many = Array.from({ length: 30 }, (_, i) =>
        as_note_path(`import/n-${String(i)}.md`),
      );
      const metas = [OTHER, ...many].map(note_meta);
      ctx.notes_port._mock_notes.set(ctx.vault.id, metas);
      ctx.stores.notes.set_notes(metas);
      await delete_items(ctx, [OTHER]);
      await delete_items(ctx, many);

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);
      expect(ctx.vault_notes()).toHaveLength(30);
      await ctx.registry.execute(ACTION_IDS.note_undo_delete);
      expect(ctx.vault_notes()).toHaveLength(31);
    });

    it("take a note one time when its folder is selected too", async () => {
      const ctx = setup();

      await delete_items(ctx, ["docs", ALPHA]);

      expect(ctx.stores.notes.deleted_items.map((item) => item.path)).toEqual([
        "docs",
      ]);
      expect(ctx.vault_notes()).toEqual([OTHER]);
    });

    it("include a file that is not a note", async () => {
      const ctx = setup();

      await delete_items(ctx, ["docs/a.pdf", OTHER]);

      expect(ctx.stores.notes.deleted_items.map((item) => item.path)).toEqual([
        "docs/a.pdf",
        OTHER,
      ]);
      expect(ctx.vault_notes()).toEqual([ALPHA, BETA]);
    });

    it("stay one by one when a delete fails, and the others go", async () => {
      const ctx = setup();
      const delete_note = ctx.notes_port.delete_note.bind(ctx.notes_port);
      ctx.notes_port.delete_note = (vault_id, path) =>
        path === BETA
          ? Promise.reject(new Error("permission denied"))
          : delete_note(vault_id, path);

      await delete_items(ctx, [ALPHA, BETA, OTHER]);

      expect(ctx.vault_notes()).toEqual([BETA]);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Couldn't delete beta",
        expect.anything(),
      );
      expect(vi.mocked(toast).mock.calls.map(([message]) => message)).toEqual([
        "Deleted 2 items",
      ]);
    });
  });

  describe("a note that the caller knows only by its path", () => {
    it.each([
      ["loaded", [ALPHA, BETA, OTHER]],
      ["in a folder that the tree did not load", [OTHER]],
    ])("goes to the trash with Undo when it is %s", async (_case, loaded) => {
      const ctx = setup();
      ctx.stores.notes.set_notes(loaded.map(note_meta));

      await ctx.registry.execute(ACTION_IDS.note_request_delete, ALPHA);

      expect(ctx.vault_notes()).toEqual([BETA, OTHER]);
      expect(ctx.stores.notes.deleted_items).toMatchObject([{ path: ALPHA }]);
    });

    it("shows a message when the note does not exist", async () => {
      const ctx = setup();
      ctx.notes_port.read_note = () =>
        Promise.reject(new Error("note not found"));

      await ctx.registry.execute(ACTION_IDS.note_request_delete, "gone.md");

      expect(toast.error).toHaveBeenCalledWith("Note no longer exists");
      expect(ctx.stores.notes.deleted_items).toEqual([]);
    });
  });

  describe("a folder with two notes", () => {
    it("closes the tabs of the notes inside and offers Undo", async () => {
      const ctx = setup();
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(BETA, "beta");
      ctx.stores.notes.set_starred_paths([BETA, OTHER]);

      await ctx.registry.execute(ACTION_IDS.folder_request_delete, "docs");
      await flush_background_work();

      expect(ctx.vault_notes()).toEqual([OTHER]);
      expect(ctx.store_notes()).toEqual([OTHER]);
      expect(ctx.stores.notes.folder_paths).toEqual([]);
      expect(ctx.tab_ids()).toEqual([OTHER]);
      expect(ctx.stores.tab.active_tab_id).toBe(OTHER);
      expect(ctx.stores.editor.open_note?.meta.path).toBe(OTHER);
      expect(ctx.stores.notes.starred_paths).toEqual([OTHER]);
      expect(ctx.index_port._calls.remove_notes_by_prefix).toContainEqual({
        vault_id: ctx.vault.id,
        prefix: "docs/",
      });
      expect(last_undo_toast().message).toBe("Deleted docs");
    });

    it("comes back with both notes, their tabs, the star and index entries on undo", async () => {
      const ctx = setup();
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(BETA, "beta");
      ctx.stores.notes.set_starred_paths([BETA, OTHER]);
      await ctx.registry.execute(ACTION_IDS.folder_request_delete, "docs");
      await flush_background_work();

      last_undo_toast().options.action.onClick();
      await flush_background_work();

      expect(ctx.vault_notes().sort()).toEqual([ALPHA, BETA, OTHER]);
      expect(ctx.notes_port._mock_folders.get(ctx.vault.id)).toEqual(["docs"]);
      expect(ctx.store_notes()).toEqual([ALPHA, BETA, OTHER]);
      expect(ctx.stores.notes.folder_paths).toEqual(["docs"]);
      expect(ctx.tab_ids()).toEqual([ALPHA, OTHER, BETA]);
      expect(ctx.stores.tab.active_tab_id).toBe(BETA);
      expect(ctx.stores.editor.open_note?.meta.path).toBe(BETA);
      expect([...ctx.stores.notes.starred_paths].sort()).toEqual([BETA, OTHER]);
      expect(ctx.index_port._calls.sync_index_paths).toEqual([
        {
          vault_id: ctx.vault.id,
          changed_paths: [ALPHA, BETA],
          removed_paths: [],
        },
      ]);
      expect(toast.success).toHaveBeenCalledWith("Restored docs");
    });

    it("restores under a suffixed name with its tabs and stars when a folder was recreated at the original path", async () => {
      const ctx = setup();
      const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(BETA, "beta");
      ctx.stores.notes.set_starred_paths([BETA, OTHER]);
      await ctx.registry.execute(ACTION_IDS.folder_request_delete, "docs");
      await flush_background_work();
      ctx.notes_port._mock_folders.set(ctx.vault.id, ["docs"]);
      ctx.stores.notes.add_folder_path("docs");

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);
      await flush_background_work();

      const alpha = as_note_path("docs-2/alpha.md");
      const beta = as_note_path("docs-2/beta.md");
      expect(toast.success).toHaveBeenCalledWith(
        "Restored as docs-2 because docs already exists",
      );
      expect(disk.get(alpha)).toBe("on disk");
      expect(disk.get(beta)).toBe("on disk");
      expect(disk.has(ALPHA)).toBe(false);
      expect(ctx.store_notes()).toEqual([alpha, beta, OTHER]);
      expect(ctx.stores.notes.folder_paths).toEqual(["docs", "docs-2"]);
      expect(ctx.tab_ids()).toEqual([alpha, OTHER, beta]);
      expect(ctx.stores.tab.active_tab_id).toBe(beta);
      expect(ctx.stores.editor.open_note?.meta.path).toBe(beta);
      expect([...ctx.stores.notes.starred_paths].sort()).toEqual([beta, OTHER]);
      expect(ctx.index_port._calls.sync_index_paths).toEqual([
        {
          vault_id: ctx.vault.id,
          changed_paths: [alpha, beta],
          removed_paths: [],
        },
      ]);
      expect(ctx.stores.notes.deleted_items).toEqual([]);
    });
  });
  describe("with unsaved edits", () => {
    it("writes the edited buffer of the open note before trashing, so Undo restores the edits", async () => {
      const ctx = setup();
      const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
      const write_and_index = vi.spyOn(ctx.notes_port, "write_and_index_note");
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      edit_active_note(ctx, ALPHA);

      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );
      expect(disk.has(ALPHA)).toBe(false);

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);

      expect(disk.get(ALPHA)).toBe(`edited ${ALPHA}`);
      expect(write_and_index).not.toHaveBeenCalled();
      expect(toast.success).toHaveBeenCalledWith("Restored alpha");
    });

    it("writes every dirty note inside a deleted folder, open or in a background tab", async () => {
      const ctx = setup();
      const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      edit_background_note(ctx, ALPHA);
      ctx.stores.tab.open_tab(BETA, "beta");
      edit_active_note(ctx, BETA);

      await ctx.registry.execute(ACTION_IDS.folder_request_delete, "docs");
      await ctx.registry.execute(ACTION_IDS.note_undo_delete);

      expect(disk.get(ALPHA)).toBe(`edited ${ALPHA}`);
      expect(disk.get(BETA)).toBe(`edited ${BETA}`);
      expect(disk.get(OTHER)).toBe("on disk");
    });

    it("deletes nothing and keeps the dirty tab when the edits cannot be written", async () => {
      const ctx = setup();
      const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      edit_active_note(ctx, ALPHA);
      ctx.notes_port.write_note = vi
        .fn()
        .mockRejectedValue(new Error("disk full"));

      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );

      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't delete alpha",
        expect.objectContaining({
          description:
            "Its unsaved changes could not be saved. It was not deleted.",
        }),
      );
      expect(toast).not.toHaveBeenCalled();
      expect(ctx.notes_port._calls.delete_note).toEqual([]);
      expect(disk.get(ALPHA)).toBe("on disk");
      expect(ctx.store_notes()).toEqual([ALPHA, BETA, OTHER]);
      expect(ctx.tab_ids()).toEqual([OTHER, ALPHA]);
      expect(
        ctx.stores.tab.tabs.find((tab) => tab.id === ALPHA)?.is_dirty,
      ).toBe(true);
      expect(ctx.stores.notes.deleted_items).toEqual([]);
    });
  });

  describe("with unsaved edits in the split pane", () => {
    function open_alpha_only_in_split(ctx: ReturnType<typeof setup>) {
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.open_tab(ALPHA, "alpha", "secondary");
    }

    it.each([
      ["the note", ACTION_IDS.note_request_delete, note_meta(ALPHA)],
      ["its folder", ACTION_IDS.folder_request_delete, "docs"],
    ])(
      "writes the split buffer before trashing %s, so Undo restores the edits",
      async (_target, action_id, arg) => {
        const ctx = setup();
        const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
        open_alpha_only_in_split(ctx);
        edit_split_note(ctx, ALPHA);

        await ctx.registry.execute(action_id, arg);
        expect(disk.has(ALPHA)).toBe(false);

        await ctx.registry.execute(ACTION_IDS.note_undo_delete);

        expect(disk.get(ALPHA)).toBe(`split edit ${ALPHA}`);
        expect(disk.get(OTHER)).toBe("on disk");
      },
    );

    it("writes the split buffer, not the stale tab cache it was mounted from", async () => {
      const ctx = setup();
      const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
      ctx.stores.tab.open_tab(ALPHA, "alpha");
      edit_background_note(ctx, ALPHA);
      ctx.stores.tab.open_tab(OTHER, "other");
      ctx.stores.tab.move_tab_to_pane(ALPHA, "secondary");
      edit_split_note(ctx, ALPHA);

      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );
      await ctx.registry.execute(ACTION_IDS.note_undo_delete);

      expect(writes_to(ctx, ALPHA)).toEqual([`split edit ${ALPHA}`]);
      expect(disk.get(ALPHA)).toBe(`split edit ${ALPHA}`);
    });

    it.each([
      ["secondary", `split edit ${ALPHA}`],
      ["primary", `edited ${ALPHA}`],
    ] as const)(
      "keeps the %s pane's buffer when the note is dirty in both panes and that pane has focus",
      async (focused_pane, expected) => {
        const ctx = setup();
        const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
        ctx.stores.tab.open_tab(ALPHA, "alpha");
        edit_active_note(ctx, ALPHA);
        ctx.stores.tab.open_tab(ALPHA, "alpha", "secondary");
        edit_split_note(ctx, ALPHA);
        ctx.stores.tab.set_active_pane(focused_pane);

        await ctx.registry.execute(
          ACTION_IDS.note_request_delete,
          note_meta(ALPHA),
        );
        await ctx.registry.execute(ACTION_IDS.note_undo_delete);

        expect(writes_to(ctx, ALPHA)).toHaveLength(2);
        expect(disk.get(ALPHA)).toBe(expected);
      },
    );

    it("deletes nothing when the split buffer cannot be written", async () => {
      const ctx = setup();
      const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
      open_alpha_only_in_split(ctx);
      edit_split_note(ctx, ALPHA);
      ctx.notes_port.write_note = vi
        .fn()
        .mockRejectedValue(new Error("disk full"));

      await ctx.registry.execute(ACTION_IDS.folder_request_delete, "docs");

      expect(toast.error).toHaveBeenCalledWith(
        "Couldn't delete docs",
        expect.objectContaining({
          description:
            "Its unsaved changes could not be saved. It was not deleted.",
        }),
      );
      expect(toast).not.toHaveBeenCalled();
      expect(ctx.notes_port._calls.delete_folder).toEqual([]);
      expect(disk.get(ALPHA)).toBe("on disk");
      expect(ctx.tab_ids()).toEqual([OTHER, pane_tab_id("secondary", ALPHA)]);
      expect(ctx.secondary_store.open_note?.is_dirty).toBe(true);
      expect(ctx.stores.notes.deleted_items).toEqual([]);
    });
  });
});

describe("pending proposals of a deleted note", () => {
  const on_alpha = (id: string) =>
    make_proposal({ id, target: { kind: "note", note_path: ALPHA } });

  async function delete_and_undo(before_undo: (ctx: Context) => void) {
    const ctx = setup();
    const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
    ctx.stores.assistant_proposals.add(on_alpha("deleted"));
    await ctx.registry.execute(
      ACTION_IDS.note_request_delete,
      note_meta(ALPHA),
    );
    before_undo({ ctx, disk });
    await ctx.registry.execute(ACTION_IDS.note_undo_delete);
    return ctx.stores.assistant_proposals.proposals.map(
      ({ id, target, status }) => [id, proposal_path(target), status],
    );
  }
  type Context = {
    ctx: ReturnType<typeof setup>;
    disk: Map<string, string>;
  };

  it("follow the note when Undo gives it a new name, and a newer note keeps its own", async () => {
    expect(
      await delete_and_undo(({ ctx, disk }) => {
        occupy_note(ctx, disk, ALPHA);
        ctx.stores.assistant_proposals.add(on_alpha("newer"));
        ctx.stores.assistant_proposals.set_stale("deleted", "missing");
      }),
    ).toEqual([
      ["deleted", ALPHA_2, "pending"],
      ["newer", ALPHA, "pending"],
    ]);
  });

  it("do not follow a newer note at the old path, and Undo brings them back", async () => {
    const at_rename: unknown[] = [];
    expect(
      await delete_and_undo(({ ctx, disk }) => {
        const { proposals } = ctx.stores.assistant_proposals;
        at_rename.push(proposals.map((p) => [p.status, p.stale_reason]));
        occupy_note(ctx, disk, ALPHA);
        ctx.stores.assistant_proposals.add(on_alpha("newer"));
        follow_moved_paths(ctx, ctx.stores.vault.vault?.id, [
          { from: ALPHA, to: "docs/renamed.md" },
        ]);
      }),
    ).toEqual([
      ["deleted", ALPHA_2, "pending"],
      ["newer", "docs/renamed.md", "pending"],
    ]);
    expect(at_rename).toEqual([[["stale", "missing"]]]);
  });

  it("come back only with their own note, not with a newer note that was deleted too", async () => {
    const ctx = setup();
    const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
    const store = ctx.stores.assistant_proposals;
    const rows = () => store.proposals.map((p) => [p.id, p.status]);
    const delete_alpha = () =>
      ctx.registry.execute(ACTION_IDS.note_request_delete, note_meta(ALPHA));

    store.add(on_alpha("first"));
    await delete_alpha();
    occupy_note(ctx, disk, ALPHA);
    store.add(on_alpha("second"));
    await delete_alpha();

    await ctx.registry.execute(ACTION_IDS.note_undo_delete);
    expect(rows()).toEqual([
      ["first", "stale"],
      ["second", "pending"],
    ]);

    await ctx.registry.execute(ACTION_IDS.note_undo_delete);
    expect(rows()).toEqual([
      ["first", "pending"],
      ["second", "pending"],
    ]);
    expect(store.proposals.map((p) => proposal_path(p.target))).toEqual([
      ALPHA_2,
      ALPHA,
    ]);
  });

  it("stay pending when the delete fails", async () => {
    const ctx = setup();
    ctx.stores.assistant_proposals.add(on_alpha("p"));
    ctx.notes_port.delete_note = vi.fn().mockRejectedValue(new Error("busy"));
    await ctx.registry.execute(
      ACTION_IDS.note_request_delete,
      note_meta(ALPHA),
    );
    expect(ctx.stores.assistant_proposals.pending).toHaveLength(1);
  });

  it("stay when Undo gives the note its old name", async () => {
    expect(await delete_and_undo(() => undefined)).toEqual([
      ["deleted", ALPHA, "pending"],
    ]);
  });
});

describe("the chat scopes of a deleted note", () => {
  function ask_about(chat: AssistantChatStore, path: NotePath): string {
    chat.start_new_session();
    chat.set_scope({ notes: [path] });
    chat.add_user_message("question");
    return chat.active_id ?? "";
  }

  it("follow the note to its new name, and a chat about the newer note stays", async () => {
    const ctx = setup();
    const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
    const about_deleted = ask_about(ctx.chat, ALPHA);
    await ctx.registry.execute(
      ACTION_IDS.note_request_delete,
      note_meta(ALPHA),
    );
    occupy_note(ctx, disk, ALPHA);
    const about_newer = ask_about(ctx.chat, ALPHA);

    await ctx.registry.execute(ACTION_IDS.note_undo_delete);

    expect(ctx.chat.store.get(about_deleted)?.scope.notes).toEqual([ALPHA_2]);
    expect(ctx.chat.store.get(about_newer)?.scope.notes).toEqual([ALPHA]);
    expect(ctx.chat.scope.notes).toEqual([ALPHA]);
  });

  it("follow in a chat that has no message yet", async () => {
    const ctx = setup();
    const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
    ctx.chat.set_scope({ notes: [ALPHA] });
    await ctx.registry.execute(
      ACTION_IDS.note_request_delete,
      note_meta(ALPHA),
    );
    occupy_note(ctx, disk, ALPHA);

    await ctx.registry.execute(ACTION_IDS.note_undo_delete);

    expect(ctx.chat.scope.notes).toEqual([ALPHA_2]);
  });
});

describe("the scope of a chat that had no message at the delete", () => {
  async function scoped_delete() {
    const ctx = setup();
    const disk = attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
    ctx.chat.set_scope({ notes: [ALPHA] });
    await ctx.registry.execute(
      ACTION_IDS.note_request_delete,
      note_meta(ALPHA),
    );
    occupy_note(ctx, disk, ALPHA);
    return ctx;
  }

  it("follows after the first prompt, and a new unsaved chat stays", async () => {
    const ctx = await scoped_delete();
    ctx.chat.add_user_message("question");
    const first = ctx.chat.active_id ?? "";
    ctx.chat.start_new_session();
    ctx.chat.set_scope({ notes: [ALPHA] });

    await ctx.registry.execute(ACTION_IDS.note_undo_delete);

    expect(ctx.chat.store.get(first)?.scope.notes).toEqual([ALPHA_2]);
    expect(ctx.chat.scope.notes).toEqual([ALPHA]);
  });

  it("follows in the open chat after its first prompt", async () => {
    const ctx = await scoped_delete();
    ctx.chat.add_user_message("question");

    await ctx.registry.execute(ACTION_IDS.note_undo_delete);

    expect(ctx.chat.scope.notes).toEqual([ALPHA_2]);
    expect(ctx.chat.active?.scope.notes).toEqual([ALPHA_2]);
  });

  it("does not move a different chat after the unsaved one was left", async () => {
    const ctx = await scoped_delete();
    ctx.chat.start_new_session();
    ctx.chat.set_scope({ notes: [ALPHA] });

    await ctx.registry.execute(ACTION_IDS.note_undo_delete);

    expect(ctx.chat.scope.notes).toEqual([ALPHA]);
  });
});

describe("a tab whose path has other upper and lower case than the deleted folder", () => {
  it("follows the folder to its new name", async () => {
    const ctx = setup();
    attach_disk(ctx.notes_port, [ALPHA, BETA, OTHER]);
    ctx.stores.tab.open_tab(OTHER, "other");
    ctx.stores.tab.open_tab(as_note_path("Docs/Alpha.md"), "Alpha");
    await ctx.registry.execute(ACTION_IDS.folder_request_delete, "docs");
    expect(ctx.tab_ids()).toEqual([OTHER]);
    vi.spyOn(ctx.notes_port, "restore_trashed_entry").mockResolvedValue({
      path: "docs-2",
      is_dir: true,
      note_paths: ["docs-2/alpha.md", "docs-2/beta.md"],
    });

    await ctx.registry.execute(ACTION_IDS.note_undo_delete);

    expect(ctx.tab_ids()).toEqual([OTHER, "docs-2/Alpha.md"]);
  });
});
