import { beforeEach, describe, expect, it, vi } from "vitest";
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
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { GraphStore } from "$lib/features/graph";
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { TaskStore } from "$lib/features/task/state/task_store.svelte";
import { OutlineStore } from "$lib/features/outline";
import { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { NoteMeta } from "$lib/shared/types/note";
import type { EditorService } from "$lib/features/editor/application/editor_service";
import type { AssetsPort } from "$lib/features/note/ports";
import { toast } from "$lib/shared/ui/toast";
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

  const input = {
    registry,
    stores,
    services: { note: note_service, folder: folder_service } as never,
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
    vault,
    notes_port,
    index_port,
    vault_notes,
    store_notes,
    tab_ids,
  };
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

      expect(ctx.stores.ui.delete_note_dialog.open).toBe(false);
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

    it("fails loudly and stays undoable when the original path is occupied", async () => {
      const ctx = setup();
      await ctx.registry.execute(
        ACTION_IDS.note_request_delete,
        note_meta(ALPHA),
      );
      const squatter = note_meta(ALPHA);
      ctx.notes_port._mock_notes.set(ctx.vault.id, [
        ...(ctx.notes_port._mock_notes.get(ctx.vault.id) ?? []),
        squatter,
      ]);

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);

      expect(toast.error).toHaveBeenCalledWith("Could not restore alpha", {
        description:
          "cannot restore docs/alpha.md: something already exists at that path",
      });
      expect(toast.success).not.toHaveBeenCalled();
      expect(ctx.stores.notes.deleted_items).toHaveLength(1);
      expect(ctx.notes_port._mock_trash.size).toBe(1);
      expect(ctx.stores.op.get("note.restore").status).toBe("error");

      ctx.notes_port._mock_notes.set(
        ctx.vault.id,
        (ctx.notes_port._mock_notes.get(ctx.vault.id) ?? []).filter(
          (note) => note !== squatter,
        ),
      );
      await ctx.registry.execute(ACTION_IDS.note_undo_delete);

      expect(toast.success).toHaveBeenCalledWith("Restored alpha");
      expect(ctx.notes_port._mock_trash.size).toBe(0);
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

      expect(toast.error).toHaveBeenCalledWith("Could not delete alpha", {
        description: "permission denied",
      });
      expect(toast).not.toHaveBeenCalled();
      expect(ctx.store_notes()).toEqual([ALPHA, BETA, OTHER]);
      expect(ctx.tab_ids()).toEqual([OTHER, ALPHA]);
      expect(ctx.stores.tab.active_tab_id).toBe(ALPHA);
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

      expect(ctx.stores.ui.delete_folder_dialog.open).toBe(false);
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

    it("fails loudly when a folder was recreated at the original path", async () => {
      const ctx = setup();
      await ctx.registry.execute(ACTION_IDS.folder_request_delete, "docs");
      ctx.notes_port._mock_folders.set(ctx.vault.id, ["docs"]);

      await ctx.registry.execute(ACTION_IDS.note_undo_delete);

      expect(toast.error).toHaveBeenCalledWith("Could not restore docs", {
        description:
          "cannot restore docs: something already exists at that path",
      });
      expect(ctx.store_notes()).toEqual([OTHER]);
      expect(ctx.stores.notes.deleted_items).toHaveLength(1);
    });
  });
});
