import { describe, expect, it, vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_folder_actions } from "$lib/features/folder/application/folder_actions";
import {
  register_tab_actions,
  ensure_tab_capacity,
} from "$lib/features/tab/application/tab_actions";
import { register_note_actions } from "$lib/features/note/application/note_actions";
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
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { TaskStore } from "$lib/features/task/state/task_store.svelte";
import { GraphStore } from "$lib/features/graph";
import { OutlineStore } from "$lib/features/outline";
import { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { NotePath } from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import { create_test_vault } from "../helpers/test_fixtures";
import {
  SETTINGS_TAB_ID,
  SETTINGS_TAB_TITLE,
} from "$lib/features/tab/domain/settings_tab";

function np(path: string): NotePath {
  return as_note_path(path);
}

function mock_open_note(path: string): OpenNoteState {
  return {
    meta: {
      id: as_note_path(path),
      path: as_note_path(path),
      name: path,
      title: path.replace(".md", ""),
      blurb: "",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: 0,
      file_type: null,
    },
    markdown: as_markdown_text(""),
    buffer_id: path,
    is_dirty: false,
  };
}

function mock_draft_open_note(
  path: string,
  title: string = "Untitled-1",
): OpenNoteState {
  return {
    meta: {
      id: as_note_path(path),
      path: as_note_path(path),
      name: title,
      title,
      blurb: "",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: 0,
      file_type: null,
    },
    markdown: as_markdown_text(""),
    buffer_id: `buffer:${path}`,
    is_dirty: false,
  };
}

function create_tab_actions_harness() {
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
    bases: new BasesStore(),
    task: new TaskStore(),
    graph: new GraphStore(),
    outline: new OutlineStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    assistant_proposals: new AssistantProposalStore(),
  };
  stores.vault.set_vault(create_test_vault());

  const services = {
    reference: {},
    vault: {},
    note: {
      open_note: vi.fn().mockResolvedValue({
        status: "opened",
        selected_folder_path: "",
      }),
      save_note: vi.fn().mockResolvedValue({ status: "saved" }),
      keep_unsaved_open_note: vi.fn(),
      flush_secondary_note: vi.fn(),
      scroll_secondary_to_place: vi.fn(),
      secondary_open_note: vi.fn().mockReturnValue(null),
      skip_mtime_guard: vi.fn(),
      write_note_content: vi.fn().mockResolvedValue(undefined),
      list_all_folders: vi.fn().mockResolvedValue([]),
      reset_save_operation: vi.fn(),
      reset_asset_write_operation: vi.fn(),
      reset_rename_operation: vi.fn(),
    },
    folder: {
      load_folder: vi.fn().mockResolvedValue({
        status: "loaded",
        total_count: 0,
        has_more: false,
      }),
    },
    settings: {},
    search: {},
    editor: {
      flush: vi.fn().mockReturnValue(null),
      is_mounted: vi.fn().mockReturnValue(true),
      get_position: vi.fn().mockReturnValue({
        scroll_fraction: 0,
        cursor: null,
        cursor_offset: 0,
        markdown_cursor_offset: 0,
      }),
      set_scroll_fraction: vi.fn(),
      close_buffer: vi.fn(),
    },
    clipboard: {
      copy_text: vi.fn().mockResolvedValue(undefined),
    },
    shell: {},
    tab: {
      mark_conflict: vi.fn((note_path: NotePath) =>
        stores.tab.mark_conflict(note_path),
      ),
      clear_conflict: vi.fn((note_path: NotePath) =>
        stores.tab.clear_conflict(note_path),
      ),
    },
  };

  register_tab_actions({
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
  });

  register_folder_actions({
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
  });

  register_note_actions({
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
  });

  return { registry, stores, services };
}

function side(path: string): string {
  return pane_tab_id("secondary", path);
}

describe("register_tab_actions", () => {
  describe("tab_activate", () => {
    it("activates a specific tab by id", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");

      await registry.execute(ACTION_IDS.tab_activate, "a.md");

      expect(stores.tab.active_tab_id).toBe("a.md");
    });

    it("does nothing for unknown tab id", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");

      await registry.execute(ACTION_IDS.tab_activate, "missing.md");

      expect(stores.tab.active_tab_id).toBe("a.md");
    });
  });

  describe("note cache integration", () => {
    it("capture_active_tab_snapshot caches dirty notes only", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.editor.set_open_note(mock_open_note("b.md"));

      await registry.execute(ACTION_IDS.tab_activate, "a.md");
      expect(stores.tab.get_cached_note("b.md")).toBeNull();

      stores.tab.activate_tab("b.md");
      stores.editor.set_open_note({
        ...mock_open_note("b.md"),
        is_dirty: true,
      });
      await registry.execute(ACTION_IDS.tab_activate, "a.md");
      expect(stores.tab.get_cached_note("b.md")).not.toBeNull();
    });

    it("switching away from a dirty tab saves the note", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.activate_tab("a.md");

      const dirty_note = { ...mock_open_note("a.md"), is_dirty: true };
      stores.editor.set_open_note(dirty_note);

      await registry.execute(ACTION_IDS.tab_activate, "b.md");

      expect(services.note.save_note).toHaveBeenCalledWith(
        null,
        true,
        "primary",
      );
    });

    it("switching away from a dirty tab does not save when autosave is disabled", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.ui.editor_settings = {
        ...stores.ui.editor_settings,
        autosave_enabled: false,
      };
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.activate_tab("a.md");

      const dirty_note = { ...mock_open_note("a.md"), is_dirty: true };
      stores.editor.set_open_note(dirty_note);

      await registry.execute(ACTION_IDS.tab_activate, "b.md");

      expect(services.note.save_note).not.toHaveBeenCalled();
    });

    it("switching away from a clean tab does not save", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.activate_tab("a.md");
      stores.editor.set_open_note(mock_open_note("a.md"));

      await registry.execute(ACTION_IDS.tab_activate, "b.md");

      expect(services.note.save_note).not.toHaveBeenCalled();
    });

    it("tab switch uses cached note instead of hitting disk for dirty tabs", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.activate_tab("a.md");
      const dirty_note = { ...mock_open_note("a.md"), is_dirty: true };
      stores.tab.set_cached_note("a.md", dirty_note);
      stores.editor.set_open_note(dirty_note);

      await registry.execute(ACTION_IDS.tab_activate, "b.md");
      stores.editor.set_open_note(mock_open_note("b.md"));
      const open_note_calls_before = services.note.open_note.mock.calls.length;

      await registry.execute(ACTION_IDS.tab_activate, "a.md");

      expect(services.note.open_note.mock.calls.length).toBe(
        open_note_calls_before,
      );
      expect(stores.editor.open_note?.meta.path).toBe("a.md");
    });

    it("close_tab_immediate clears cache for closed tab", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.set_cached_note("a.md", mock_open_note("a.md"));

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.tab.get_cached_note("a.md")).toBeNull();
    });
  });

  describe("tab_activate_by_index", () => {
    it("switches to tab by numeric index", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.open_tab(np("c.md"), "c");

      await registry.execute(ACTION_IDS.tab_activate_by_index, 0);

      expect(stores.tab.active_tab_id).toBe("a.md");
    });

    it("does nothing for out-of-range index", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");

      await registry.execute(ACTION_IDS.tab_activate_by_index, 5);

      expect(stores.tab.active_tab_id).toBe("a.md");
    });
  });

  describe("tab_close", () => {
    it("closes clean tab immediately", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.tab.tabs).toHaveLength(1);
      expect(stores.tab.tabs[0]?.id).toBe("a.md");
    });

    it("clears outline store when last tab is closed", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.outline.set_headings([
        { id: "h-1", level: 1, text: "Title", pos: 0 },
      ]);

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.tab.tabs).toHaveLength(0);
      expect(stores.outline.headings).toHaveLength(0);
    });

    it("clears open_note when closing the last tab", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.editor.set_open_note(mock_open_note("a.md"));

      await registry.execute(ACTION_IDS.tab_close, "a.md");

      expect(stores.tab.tabs).toHaveLength(0);
      expect(stores.editor.open_note).toBeNull();
      expect(stores.editor.editor_mode).toBe("visual");
    });

    it("flushes pending editor edits before tearing down the active tab", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.editor.set_open_note(mock_open_note("b.md"));
      services.editor.flush.mockClear();

      await registry.execute(ACTION_IDS.tab_close);

      expect(services.editor.flush).toHaveBeenCalledTimes(1);
    });

    it("does not flush when closing an inactive tab", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.editor.set_open_note(mock_open_note("b.md"));
      services.editor.flush.mockClear();

      await registry.execute(ACTION_IDS.tab_close, "a.md");

      expect(services.editor.flush).not.toHaveBeenCalled();
    });

    it("resets editor split_view when closing the last tab", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.editor.set_open_note(mock_open_note("a.md"));
      stores.editor.set_split_view(true);
      stores.editor.set_editor_mode("source");

      await registry.execute(ACTION_IDS.tab_close, "a.md");

      expect(stores.editor.split_view).toBe(false);
      expect(stores.editor.editor_mode).toBe("visual");
    });

    it("clears open_note even when close_buffer throws", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.editor.set_open_note(mock_open_note("a.md"));
      services.editor.close_buffer.mockImplementation(() => {
        throw new Error("simulated close_buffer failure");
      });

      await registry.execute(ACTION_IDS.tab_close, "a.md").catch(() => {});

      expect(stores.tab.tabs).toHaveLength(0);
      expect(stores.editor.open_note).toBeNull();
    });

    it("shows confirmation dialog for dirty tab", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.set_dirty("a.md", true);

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.ui.tab_close_confirm.open).toBe(true);
      expect(stores.ui.tab_close_confirm.tab_id).toBe("a.md");
      expect(stores.tab.tabs).toHaveLength(1);
    });

    it("does not close pinned tab via keyboard shortcut", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.pin_tab("a.md");

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.tab.tabs).toHaveLength(1);
    });

    it("closes pinned tab when tab_id is explicitly provided", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.pin_tab("a.md");

      await registry.execute(ACTION_IDS.tab_close, "a.md");

      expect(stores.tab.tabs).toHaveLength(0);
    });
  });

  describe("tab_close_other", () => {
    it("closes all tabs except specified one", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.open_tab(np("c.md"), "c");

      await registry.execute(ACTION_IDS.tab_close_other, "b.md");

      expect(stores.tab.tabs).toHaveLength(1);
      expect(stores.tab.tabs[0]?.id).toBe("b.md");
    });
  });

  describe("tab_next / tab_prev", () => {
    it("cycles to next tab", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.open_tab(np("c.md"), "c");
      stores.tab.activate_tab("a.md");

      await registry.execute(ACTION_IDS.tab_next);

      expect(stores.tab.active_tab_id).toBe("b.md");
    });

    it("wraps from last to first tab", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");

      await registry.execute(ACTION_IDS.tab_next);

      expect(stores.tab.active_tab_id).toBe("a.md");
    });

    it("cycles to previous tab", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.open_tab(np("c.md"), "c");
      stores.tab.activate_tab("b.md");

      await registry.execute(ACTION_IDS.tab_prev);

      expect(stores.tab.active_tab_id).toBe("a.md");
    });

    it("wraps from first to last tab", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.activate_tab("a.md");

      await registry.execute(ACTION_IDS.tab_prev);

      expect(stores.tab.active_tab_id).toBe("b.md");
    });
  });

  describe("tab_reopen_closed", () => {
    it("reopens the last closed tab from history", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.push_closed_history({
        kind: "note",
        note_path: np("closed.md"),
        title: "closed",
        pane: "primary",
        scroll_fraction: 0.5,
        cursor: null,
        draft_note: null,
      });

      await registry.execute(ACTION_IDS.tab_reopen_closed);

      expect(stores.tab.tabs.map((t) => t.id)).toContain("closed.md");
      expect(services.note.open_note).toHaveBeenCalledWith("closed.md", false);
    });

    it("reopens a tab closed by close_other_tabs", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.activate_tab("b.md");
      stores.editor.set_open_note(mock_open_note("b.md"));

      await registry.execute(ACTION_IDS.tab_close_other, "b.md");
      await registry.execute(ACTION_IDS.tab_reopen_closed);

      expect(stores.tab.tabs.map((tab) => tab.id)).toContain("a.md");
      expect(services.note.open_note).toHaveBeenCalledWith("a.md", false);
    });

    it("restores an untitled draft from closed history", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      const draft_path = np("draft:1:Untitled-1");
      const untitled_note = {
        ...mock_draft_open_note("draft:1:Untitled-1"),
        buffer_id: "untitled-buffer",
        markdown: as_markdown_text("draft"),
        is_dirty: true,
      };

      stores.tab.open_tab(np("other.md"), "other");
      stores.editor.set_open_note(mock_open_note("other.md"));
      stores.tab.push_closed_history({
        kind: "note",
        note_path: draft_path,
        title: "Untitled-1",
        pane: "primary",
        scroll_fraction: 0,
        cursor: null,
        draft_note: untitled_note,
      });

      await registry.execute(ACTION_IDS.tab_reopen_closed);

      expect(stores.tab.active_tab_id).toBe(draft_path);
      expect(stores.editor.open_note?.meta.path).toBe(draft_path);
      expect(stores.editor.open_note?.markdown).toBe(as_markdown_text("draft"));
      expect(stores.tab.active_tab?.is_dirty).toBe(true);
      expect(services.note.open_note).not.toHaveBeenCalledWith(
        draft_path,
        false,
      );
    });
  });

  describe("tab_pin / tab_unpin", () => {
    it("pins and unpins a tab", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");

      await registry.execute(ACTION_IDS.tab_pin, "a.md");
      expect(stores.tab.tabs[0]?.is_pinned).toBe(true);

      await registry.execute(ACTION_IDS.tab_unpin, "a.md");
      expect(stores.tab.tabs[0]?.is_pinned).toBe(false);
    });
  });

  describe("tab_move_left / tab_move_right", () => {
    it("moves active tab right", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.activate_tab("a.md");

      await registry.execute(ACTION_IDS.tab_move_right);

      expect(stores.tab.tabs.map((t) => t.id)).toEqual(["b.md", "a.md"]);
    });

    it("moves active tab left", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.activate_tab("b.md");

      await registry.execute(ACTION_IDS.tab_move_left);

      expect(stores.tab.tabs.map((t) => t.id)).toEqual(["b.md", "a.md"]);
    });
  });

  describe("tab close confirm flow", () => {
    it("saves and closes tab via confirm_close_save", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.set_dirty("a.md", true);

      stores.ui.tab_close_confirm = {
        open: true,
        tab_id: "a.md",
        tab_title: "a",
        pending_dirty_tab_ids: [],
        close_mode: "single",
        keep_tab_id: null,
        apply_to_all: false,
        has_conflict: false,
      };

      await registry.execute(ACTION_IDS.tab_confirm_close_save);

      expect(stores.ui.tab_close_confirm.open).toBe(false);
      expect(services.note.save_note).toHaveBeenCalledWith(
        null,
        true,
        "primary",
        { raw: false },
      );
      expect(stores.tab.tabs).toHaveLength(0);
    });

    it("keeps the mtime guard on when saving a conflicted active tab", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.set_dirty("a.md", true);
      stores.tab.mark_conflict(np("a.md"));
      stores.editor.set_open_note({
        ...mock_open_note("a.md"),
        is_dirty: true,
      });
      services.note.save_note.mockResolvedValueOnce({ status: "conflict" });

      stores.ui.tab_close_confirm = {
        open: true,
        tab_id: "a.md",
        tab_title: "a",
        pending_dirty_tab_ids: [],
        close_mode: "single",
        keep_tab_id: null,
        apply_to_all: false,
        has_conflict: false,
      };

      await registry.execute(ACTION_IDS.tab_confirm_close_save);

      expect(services.note.skip_mtime_guard).not.toHaveBeenCalled();
      expect(stores.ui.tab_close_confirm.has_conflict).toBe(true);
      expect(stores.ui.tab_close_confirm.open).toBe(true);
      expect(stores.tab.tabs).toHaveLength(1);
    });

    it("bypasses the guard only when the user picks Overwrite disk", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.set_dirty("a.md", true);
      stores.tab.mark_conflict(np("a.md"));
      stores.editor.set_open_note({
        ...mock_open_note("a.md"),
        is_dirty: true,
      });

      stores.ui.tab_close_confirm = {
        open: true,
        tab_id: "a.md",
        tab_title: "a",
        pending_dirty_tab_ids: [],
        close_mode: "single",
        keep_tab_id: null,
        apply_to_all: false,
        has_conflict: true,
      };

      await registry.execute(ACTION_IDS.tab_confirm_close_overwrite);

      expect(services.note.skip_mtime_guard).toHaveBeenCalledWith("a.md");
      expect(services.note.save_note).toHaveBeenCalledWith(
        null,
        true,
        "primary",
        { raw: false },
      );
      expect(stores.tab.tabs).toHaveLength(0);
    });

    it("halts a save-all batch at the first conflicted tab", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.open_tab(np("c.md"), "c");
      stores.tab.set_dirty("a.md", true);
      stores.tab.set_dirty("b.md", true);
      stores.tab.set_dirty("c.md", true);
      stores.tab.activate_tab("a.md");
      stores.tab.set_cached_note("b.md", mock_open_note("b.md"));
      stores.tab.set_cached_note("c.md", mock_open_note("c.md"));
      services.note.write_note_content.mockRejectedValueOnce(
        new Error("conflict:mtime_mismatch"),
      );

      stores.ui.tab_close_confirm = {
        open: true,
        tab_id: "a.md",
        tab_title: "a",
        pending_dirty_tab_ids: ["b.md", "c.md"],
        close_mode: "all",
        keep_tab_id: null,
        apply_to_all: true,
        has_conflict: false,
      };

      await registry.execute(ACTION_IDS.tab_confirm_close_save);

      expect(stores.ui.tab_close_confirm.tab_id).toBe("b.md");
      expect(stores.ui.tab_close_confirm.has_conflict).toBe(true);
      expect(stores.ui.tab_close_confirm.pending_dirty_tab_ids).toEqual([
        "c.md",
      ]);
      expect(stores.tab.tabs).toHaveLength(3);
    });

    it("does not close the tab when save fails", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.set_dirty("a.md", true);
      services.note.save_note.mockResolvedValueOnce({
        status: "conflict",
      });

      stores.ui.tab_close_confirm = {
        open: true,
        tab_id: "a.md",
        tab_title: "a",
        pending_dirty_tab_ids: [],
        close_mode: "single",
        keep_tab_id: null,
        apply_to_all: false,
        has_conflict: false,
      };

      await registry.execute(ACTION_IDS.tab_confirm_close_save);

      expect(stores.ui.tab_close_confirm.open).toBe(true);
      expect(stores.tab.tabs).toHaveLength(1);
    });

    it("routes untitled save-and-close through the save dialog", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      const draft_path = np("draft:1:Untitled-1");
      stores.tab.open_tab(draft_path, "Untitled-1");
      stores.tab.set_dirty(draft_path, true);
      stores.editor.set_open_note({
        ...mock_draft_open_note("draft:1:Untitled-1"),
        buffer_id: "untitled-buffer",
        is_dirty: true,
      });

      stores.ui.tab_close_confirm = {
        open: true,
        tab_id: draft_path,
        tab_title: "Untitled-1",
        pending_dirty_tab_ids: [],
        close_mode: "single",
        keep_tab_id: null,
        apply_to_all: false,
        has_conflict: false,
      };

      await registry.execute(ACTION_IDS.tab_confirm_close_save);

      expect(stores.ui.tab_close_confirm.open).toBe(false);
      expect(stores.ui.save_note_dialog.open).toBe(true);
      expect(stores.ui.save_note_dialog.source).toBe("tab_close");
      expect(services.note.save_note).not.toHaveBeenCalledWith(null, true);
    });

    it("closes an untitled tab after save dialog confirmation", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      const draft_path = np("draft:1:Untitled-1");
      stores.tab.open_tab(draft_path, "Untitled-1");
      stores.tab.set_dirty(draft_path, true);
      stores.editor.set_open_note({
        ...mock_draft_open_note("draft:1:Untitled-1"),
        buffer_id: "untitled-buffer",
        is_dirty: true,
      });
      services.note.save_note
        .mockImplementationOnce(() => {
          stores.editor.set_open_note({
            ...mock_open_note("saved.md"),
            is_dirty: false,
          });
          return Promise.resolve({
            status: "saved",
            saved_path: np("saved.md"),
          });
        })
        .mockResolvedValueOnce({
          status: "saved",
          saved_path: np("saved.md"),
        });

      stores.ui.tab_close_confirm = {
        open: true,
        tab_id: draft_path,
        tab_title: "Untitled-1",
        pending_dirty_tab_ids: [],
        close_mode: "single",
        keep_tab_id: null,
        apply_to_all: false,
        has_conflict: false,
      };

      await registry.execute(ACTION_IDS.tab_confirm_close_save);
      stores.ui.save_note_dialog.new_path = np("saved.md");
      await registry.execute(ACTION_IDS.note_confirm_save);

      expect(stores.tab.find_tab_by_path(np("saved.md"))).toBeNull();
      expect(stores.ui.save_note_dialog.open).toBe(false);
    });

    it("discards and closes tab via confirm_close_discard", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.set_dirty("a.md", true);
      stores.tab.mark_conflict(np("a.md"));

      stores.ui.tab_close_confirm = {
        open: true,
        tab_id: "a.md",
        tab_title: "a",
        pending_dirty_tab_ids: [],
        close_mode: "single",
        keep_tab_id: null,
        apply_to_all: false,
        has_conflict: false,
      };

      await registry.execute(ACTION_IDS.tab_confirm_close_discard);

      expect(stores.ui.tab_close_confirm.open).toBe(false);
      expect(stores.tab.tabs).toHaveLength(0);
      expect(stores.tab.has_conflict(np("a.md"))).toBe(false);
    });

    it("cancels close via tab_cancel_close", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.set_dirty("a.md", true);
      stores.tab.mark_conflict(np("a.md"));

      stores.ui.tab_close_confirm = {
        open: true,
        tab_id: "a.md",
        tab_title: "a",
        pending_dirty_tab_ids: [],
        close_mode: "single",
        keep_tab_id: null,
        apply_to_all: false,
        has_conflict: false,
      };

      await registry.execute(ACTION_IDS.tab_cancel_close);

      expect(stores.ui.tab_close_confirm.open).toBe(false);
      expect(stores.tab.tabs).toHaveLength(1);
      expect(stores.tab.has_conflict(np("a.md"))).toBe(true);
    });

    it("discarding close-other closes the removed tab buffer", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.set_dirty("a.md", true);
      stores.tab.set_cached_note("a.md", {
        ...mock_open_note("a.md"),
        markdown: as_markdown_text("draft"),
        is_dirty: true,
      });
      stores.tab.activate_tab("b.md");
      stores.editor.set_open_note(mock_open_note("b.md"));

      await registry.execute(ACTION_IDS.tab_close_other, "b.md");
      await registry.execute(ACTION_IDS.tab_confirm_close_discard);

      expect(services.editor.close_buffer).toHaveBeenCalledWith("a.md");
      expect(stores.tab.find_tab_by_path(np("a.md"))).toBeNull();
      expect(stores.tab.get_cached_note("a.md")).toBeNull();
    });

    it("discarding close-other records the removed tab for reopen", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.set_dirty("a.md", true);
      stores.tab.set_cached_note("a.md", {
        ...mock_open_note("a.md"),
        markdown: as_markdown_text("draft"),
        is_dirty: true,
      });
      stores.tab.activate_tab("b.md");
      stores.editor.set_open_note(mock_open_note("b.md"));

      await registry.execute(ACTION_IDS.tab_close_other, "b.md");
      await registry.execute(ACTION_IDS.tab_confirm_close_discard);
      await registry.execute(ACTION_IDS.tab_reopen_closed);

      expect(stores.tab.tabs.map((tab) => tab.id)).toContain("a.md");
      expect(services.note.open_note).toHaveBeenCalledWith("a.md", false);
    });
  });

  describe("multi-close buffer cleanup", () => {
    it("close_other_tabs closes removed tab buffers on the clean path", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.activate_tab("b.md");
      stores.editor.set_open_note(mock_open_note("b.md"));

      await registry.execute(ACTION_IDS.tab_close_other, "b.md");

      expect(services.editor.close_buffer).toHaveBeenCalledWith("a.md");
    });
  });

  describe("ensure_tab_capacity", () => {
    it("returns true when under limit", () => {
      const { stores, services } = create_tab_actions_harness();
      stores.ui.editor_settings = {
        ...stores.ui.editor_settings,
        max_open_tabs: 5,
      };
      stores.tab.open_tab(np("a.md"), "a");

      const result = ensure_tab_capacity({
        registry: new ActionRegistry(),
        stores,
        services: services as never,
        default_mount_config: {
          reset_app_state: true,
          bootstrap_default_vault_path: null,
        },
      });

      expect(result).toBe(true);
      expect(stores.tab.tabs).toHaveLength(1);
    });

    it("evicts oldest clean tab when at limit", () => {
      const { stores, services } = create_tab_actions_harness();
      stores.ui.editor_settings = {
        ...stores.ui.editor_settings,
        max_open_tabs: 3,
      };
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.open_tab(np("c.md"), "c");
      stores.tab.activate_tab("c.md");

      const result = ensure_tab_capacity({
        registry: new ActionRegistry(),
        stores,
        services: services as never,
        default_mount_config: {
          reset_app_state: true,
          bootstrap_default_vault_path: null,
        },
      });

      expect(result).toBe(true);
      expect(stores.tab.tabs).toHaveLength(2);
      expect(stores.tab.find_tab_by_path(np("a.md"))).toBeNull();
      expect(stores.tab.closed_tab_history).toHaveLength(1);
      const entry = stores.tab.closed_tab_history[0];
      expect(entry?.kind === "note" ? entry.note_path : null).toBe("a.md");
    });

    it("returns false when all tabs are dirty or pinned", () => {
      const { stores, services } = create_tab_actions_harness();
      stores.ui.editor_settings = {
        ...stores.ui.editor_settings,
        max_open_tabs: 2,
      };
      stores.tab.open_tab(np("a.md"), "a");
      stores.tab.set_dirty("a.md", true);
      stores.tab.open_tab(np("b.md"), "b");
      stores.tab.pin_tab("b.md");
      stores.tab.activate_tab("a.md");

      const result = ensure_tab_capacity({
        registry: new ActionRegistry(),
        stores,
        services: services as never,
        default_mount_config: {
          reset_app_state: true,
          bootstrap_default_vault_path: null,
        },
      });

      expect(result).toBe(false);
      expect(stores.tab.tabs).toHaveLength(2);
    });
  });

  describe("tab_copy_path", () => {
    it("copies file path to clipboard", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("docs/note.md"), "note");

      await registry.execute(ACTION_IDS.tab_copy_path, "docs/note.md");

      expect(services.clipboard.copy_text).toHaveBeenCalledWith("docs/note.md");
    });
  });

  describe("tab_reveal_in_tree", () => {
    it("delegates to filetree reveal and expands ancestor folders", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("docs/specs/note.md"), "note");

      stores.editor.set_open_note(mock_open_note("other.md"));

      await registry.execute(
        ACTION_IDS.tab_reveal_in_tree,
        "docs/specs/note.md",
      );

      expect(stores.ui.active_view("primary")).toBe("explorer");
      expect(stores.ui.selected_folder_path).toBe("docs/specs");
      expect(stores.ui.filetree_revealed_note_path).toBe("docs/specs/note.md");
      expect(stores.ui.filetree.expanded_paths.has("docs")).toBe(true);
      expect(stores.ui.filetree.expanded_paths.has("docs/specs")).toBe(true);
    });
  });

  describe("filetree_reveal_note", () => {
    it("reveals root-level note without expanding folders", async () => {
      const { registry, stores } = create_tab_actions_harness();

      await registry.execute(ACTION_IDS.filetree_reveal_note, {
        note_path: "root.md",
      });

      expect(stores.ui.active_view("primary")).toBe("explorer");
      expect(stores.ui.selected_folder_path).toBe("");
      expect(stores.ui.filetree_revealed_note_path).toBe("root.md");
      expect(stores.ui.filetree.expanded_paths.size).toBe(0);
    });
  });

  describe("tab_close with split view", () => {
    function split_harness() {
      const harness = create_tab_actions_harness();
      const { stores } = harness;
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("c.md"), "C");
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      stores.tab.open_tab(np("d.md"), "D", "secondary");
      return harness;
    }

    it("closes the focused secondary tab and keeps the split while tabs remain", async () => {
      const { registry, stores } = split_harness();

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.tab.is_split).toBe(true);
      expect(stores.tab.secondary_active_tab_id).toBe(side("b.md"));
      expect(stores.tab.pane_tabs("primary").map((t) => t.id)).toEqual([
        "a.md",
        "c.md",
      ]);
    });

    it("closes the split when the last secondary tab closes", async () => {
      const { registry, stores } = split_harness();

      await registry.execute(ACTION_IDS.tab_close);
      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.tab.is_split).toBe(false);
      expect(stores.tab.active_pane).toBe("primary");
      expect(stores.tab.tabs.map((t) => t.id)).toEqual(["a.md", "c.md"]);
    });

    it("closes the focused primary tab and loads the next primary tab", async () => {
      const { registry, stores, services } = split_harness();
      stores.tab.activate_tab("a.md");
      stores.tab.activate_tab("c.md");
      stores.editor.set_open_note(mock_open_note("c.md"));

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.tab.active_tab_id).toBe("a.md");
      expect(stores.tab.is_split).toBe(true);
      expect(services.note.open_note).toHaveBeenCalledWith("a.md", false);
    });

    it("closes tab when split view is inactive", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.tab.is_split).toBe(false);
      expect(stores.tab.tabs).toHaveLength(0);
    });

    it("promotes the secondary tabs into the primary editor when the last primary tab closes", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      stores.tab.activate_tab("a.md");
      stores.editor.set_open_note(mock_open_note("a.md"));
      services.note.secondary_open_note.mockReturnValue({
        ...mock_open_note("b.md"),
        is_dirty: true,
      });
      stores.ui.editor_settings.autosave_enabled = false;

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.tab.tabs.map((t) => t.id)).toEqual(["b.md"]);
      expect(stores.tab.is_split).toBe(false);
      expect(stores.tab.active_tab_id).toBe("b.md");
      expect(stores.editor.open_note?.meta.path).toBe("b.md");
      expect(stores.editor.open_note?.is_dirty).toBe(true);
    });
  });

  describe("focused-pane navigation", () => {
    function split_harness() {
      const harness = create_tab_actions_harness();
      const { stores } = harness;
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("c.md"), "C");
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      stores.tab.open_tab(np("d.md"), "D", "secondary");
      stores.tab.open_tab(np("e.md"), "E", "secondary");
      return harness;
    }

    it("cycles next and previous within the focused pane", async () => {
      const { registry, stores } = split_harness();

      await registry.execute(ACTION_IDS.tab_next);
      expect(stores.tab.secondary_active_tab_id).toBe(side("b.md"));

      await registry.execute(ACTION_IDS.tab_prev);
      expect(stores.tab.secondary_active_tab_id).toBe(side("e.md"));
      expect(stores.tab.active_tab_id).toBe("c.md");
    });

    it("switches by number within the focused pane", async () => {
      const { registry, stores } = split_harness();

      await registry.execute(ACTION_IDS.tab_activate_by_index, 1);

      expect(stores.tab.secondary_active_tab_id).toBe(side("d.md"));
      expect(stores.tab.active_tab_id).toBe("c.md");
    });

    it("goes to the focused pane's last used tab", async () => {
      const { registry, stores } = split_harness();

      await registry.execute(ACTION_IDS.tab_go_to_last_used);

      expect(stores.tab.secondary_active_tab_id).toBe(side("d.md"));
    });

    it("moves the focused tab within its pane", async () => {
      const { registry, stores } = split_harness();

      await registry.execute(ACTION_IDS.tab_move_left);

      expect(stores.tab.pane_tabs("secondary").map((t) => t.id)).toEqual([
        side("b.md"),
        side("e.md"),
        side("d.md"),
      ]);
    });
  });

  describe("tab_open_to_side content delivery", () => {
    it("opens the note in the secondary pane without loading it into the primary editor", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.editor.set_open_note(mock_open_note("a.md"));

      await registry.execute(ACTION_IDS.tab_open_to_side, "b.md");

      expect(services.note.open_note).not.toHaveBeenCalled();
      expect(stores.editor.open_note?.meta.path).toBe("a.md");
      expect(stores.tab.secondary_tab?.id).toBe(side("b.md"));
      expect(stores.tab.active_pane).toBe("secondary");
    });

    it("keeps the source tab: the note is then open in both panes", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B");

      await registry.execute(ACTION_IDS.tab_open_to_side, "b.md");

      expect(stores.tab.tabs.map((t) => t.id)).toEqual([
        "a.md",
        "b.md",
        side("b.md"),
      ]);
      expect(stores.tab.active_tab_id).toBe("b.md");
    });

    it("seeds the side cache from the primary editor's buffer of the same note", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B");
      stores.editor.set_open_note({
        ...mock_open_note("b.md"),
        is_dirty: true,
      });

      await registry.execute(ACTION_IDS.tab_open_to_side, "b.md");

      const cached = stores.tab.get_cached_note(side("b.md"));
      expect(cached?.meta.path).toBe("b.md");
      expect(cached?.is_dirty).toBe(true);
    });

    it("does not seed the cache for an unrelated note", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.editor.set_open_note(mock_open_note("a.md"));

      await registry.execute(ACTION_IDS.tab_open_to_side, "b.md");

      expect(stores.tab.get_cached_note(side("b.md"))).toBeNull();
    });

    it("focuses the side tab instead of duplicating it", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      stores.tab.open_tab(np("c.md"), "C", "secondary");
      stores.tab.set_active_pane("primary");

      await registry.execute(ACTION_IDS.tab_open_to_side, "b.md");

      expect(stores.tab.pane_tabs("secondary")).toHaveLength(2);
      expect(stores.tab.secondary_active_tab_id).toBe(side("b.md"));
      expect(stores.tab.active_pane).toBe("secondary");
    });

    it("opens in the primary pane when the secondary pane is focused", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B", "secondary");

      await registry.execute(ACTION_IDS.tab_open_to_side, "c.md");

      expect(stores.tab.active_tab_id).toBe("c.md");
      expect(stores.tab.active_pane).toBe("primary");
      expect(services.note.open_note).toHaveBeenCalledWith("c.md", false);
    });
  });

  describe("tab_toggle_split", () => {
    it("duplicates the active note into the secondary pane, seeded from the editor", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.editor.set_open_note(mock_open_note("a.md"));

      await registry.execute(ACTION_IDS.tab_toggle_split);

      expect(stores.tab.is_split).toBe(true);
      expect(stores.tab.tabs.map((t) => t.id)).toEqual(["a.md", side("a.md")]);
      expect(stores.tab.get_cached_note(side("a.md"))?.meta.path).toBe("a.md");
    });

    it("toggles split direction only while split", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      expect(stores.tab.split_direction).toBe("horizontal");

      await registry.execute(ACTION_IDS.tab_toggle_split_direction);
      expect(stores.tab.split_direction).toBe("horizontal");

      stores.editor.set_open_note(mock_open_note("a.md"));
      await registry.execute(ACTION_IDS.tab_toggle_split);
      await registry.execute(ACTION_IDS.tab_toggle_split_direction);
      expect(stores.tab.split_direction).toBe("vertical");

      await registry.execute(ACTION_IDS.tab_toggle_split_direction);
      expect(stores.tab.split_direction).toBe("horizontal");
    });

    it("joins the panes into one primary tab per note when already split", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.editor.set_open_note(mock_open_note("a.md"));
      await registry.execute(ACTION_IDS.tab_toggle_split);
      stores.tab.set_active_pane("primary");
      await registry.execute(ACTION_IDS.tab_open_to_side, "b.md");

      await registry.execute(ACTION_IDS.tab_toggle_split);

      expect(stores.tab.is_split).toBe(false);
      expect(stores.tab.active_pane).toBe("primary");
      expect(stores.tab.tabs.map((t) => t.id)).toEqual(["a.md", "b.md"]);
      expect(stores.tab.active_tab_id).toBe("a.md");
    });
  });

  describe("tab_move_to_pane", () => {
    it("moves the active primary tab with its unsaved buffer and opens the next primary tab", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B");
      stores.editor.set_open_note({
        ...mock_open_note("b.md"),
        is_dirty: true,
      });
      stores.ui.editor_settings.autosave_enabled = false;

      await registry.execute(ACTION_IDS.tab_move_to_pane, "b.md");

      expect(stores.tab.pane_tabs("secondary").map((t) => t.id)).toEqual([
        side("b.md"),
      ]);
      expect(stores.tab.get_cached_note(side("b.md"))?.is_dirty).toBe(true);
      expect(stores.tab.active_tab_id).toBe("a.md");
      expect(services.note.open_note).toHaveBeenCalledWith("a.md", false);
    });

    it("drops a tab before the target in the other pane", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      stores.tab.open_tab(np("c.md"), "C", "secondary");
      stores.tab.open_tab(np("d.md"), "D");

      await registry.execute(
        ACTION_IDS.tab_move_to_pane,
        "d.md",
        "secondary",
        side("c.md"),
      );

      expect(stores.tab.pane_tabs("secondary").map((t) => t.id)).toEqual([
        side("b.md"),
        side("d.md"),
        side("c.md"),
      ]);
    });

    it("ignores non-note tabs", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_graph_tab("graph", "Graph");

      await registry.execute(ACTION_IDS.tab_move_to_pane, "graph");

      expect(stores.tab.is_split).toBe(false);
    });
  });

  describe("tab_reopen_closed into its pane", () => {
    it("reopens a closed secondary tab in the secondary pane", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      stores.tab.open_tab(np("c.md"), "C", "secondary");
      await registry.execute(ACTION_IDS.tab_close, side("c.md"));
      stores.tab.activate_tab("a.md");

      await registry.execute(ACTION_IDS.tab_reopen_closed);

      expect(stores.tab.secondary_active_tab_id).toBe(side("c.md"));
      expect(stores.tab.find_tab_in_pane("primary", np("c.md"))).toBeNull();
    });

    it("reopens a closed primary tab in the primary pane while the secondary pane is focused", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("c.md"), "C");
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      await registry.execute(ACTION_IDS.tab_close, "c.md");

      await registry.execute(ACTION_IDS.tab_reopen_closed);

      expect(stores.tab.find_tab_in_pane("primary", np("c.md"))).not.toBeNull();
      expect(stores.tab.active_tab_id).toBe("c.md");
    });
  });

  describe("secondary pane activation", () => {
    it("activating a secondary tab focuses the secondary pane without touching the primary editor", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      stores.tab.open_tab(np("c.md"), "C", "secondary");
      stores.tab.activate_tab(np("a.md"));
      stores.editor.set_open_note(mock_open_note("a.md"));

      await registry.execute(ACTION_IDS.tab_activate, side("b.md"));

      expect(stores.tab.active_pane).toBe("secondary");
      expect(stores.tab.secondary_active_tab_id).toBe(side("b.md"));
      expect(stores.editor.open_note?.meta.path).toBe("a.md");
      expect(services.note.open_note).not.toHaveBeenCalled();
    });

    it("keeps the outgoing secondary tab's unsaved edit in its cache", async () => {
      const { registry, stores, services } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      stores.tab.open_tab(np("c.md"), "C", "secondary");
      stores.ui.editor_settings.autosave_enabled = false;
      services.note.secondary_open_note.mockReturnValue({
        ...mock_open_note("c.md"),
        is_dirty: true,
      });

      await registry.execute(ACTION_IDS.tab_activate, side("b.md"));

      expect(stores.tab.get_cached_note(side("c.md"))?.is_dirty).toBe(true);
      expect(
        stores.tab.find_tab_in_pane("secondary", np("c.md"))?.is_dirty,
      ).toBe(true);
    });

    it("activating a primary tab focuses the primary pane", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B", "secondary");

      await registry.execute(ACTION_IDS.tab_activate, "a.md");

      expect(stores.tab.active_pane).toBe("primary");
    });
  });

  describe("snapshot attribution guard", () => {
    it("does not cache the primary note under the secondary tab id", async () => {
      const { registry, stores } = create_tab_actions_harness();
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      stores.editor.set_open_note({
        ...mock_open_note("a.md"),
        is_dirty: true,
      });

      await registry.execute(ACTION_IDS.tab_activate, "a.md");

      expect(stores.tab.get_cached_note(side("b.md"))).toBeNull();
    });
  });

  describe("secondary pane edits", () => {
    const B = side("b.md");

    function edited_note(path: string): OpenNoteState {
      return {
        ...mock_open_note(path),
        markdown: as_markdown_text("edited in the side pane"),
        is_dirty: true,
      };
    }

    function setup_dirty_secondary() {
      const harness = create_tab_actions_harness();
      const { stores, services } = harness;
      stores.tab.open_tab(np("a.md"), "A");
      stores.tab.set_cached_note(B, mock_open_note("b.md"));
      stores.tab.open_tab(np("b.md"), "B", "secondary");
      stores.editor.set_open_note(mock_open_note("a.md"));
      stores.tab.set_dirty(B, true);
      let secondary: OpenNoteState | null = edited_note("b.md");
      services.note.secondary_open_note.mockImplementation(() => secondary);
      services.note.save_note.mockImplementation(
        (_path: unknown, _overwrite: unknown, target: unknown) => {
          if (target === "secondary" && secondary) {
            secondary = { ...secondary, is_dirty: false };
          }
          return Promise.resolve({ status: "saved" });
        },
      );
      return harness;
    }

    it("asks before closing a dirty secondary tab from the keyboard", async () => {
      const { registry, stores } = setup_dirty_secondary();

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.tab.secondary_tab?.id).toBe(B);
      expect(stores.ui.tab_close_confirm.open).toBe(true);
      expect(stores.ui.tab_close_confirm.tab_id).toBe(B);
    });

    it("saves the secondary editor's buffer when the close prompt says save", async () => {
      const { registry, stores, services } = setup_dirty_secondary();
      await registry.execute(ACTION_IDS.tab_close, B);

      await registry.execute(ACTION_IDS.tab_confirm_close_save);

      expect(services.note.save_note).toHaveBeenCalledWith(
        null,
        true,
        "secondary",
        { raw: false },
      );
      expect(services.note.write_note_content).not.toHaveBeenCalled();
      expect(stores.tab.find_tab_by_path(np("b.md"))).toBeNull();
    });

    it("saves the secondary edit before unsplitting when autosave is on", async () => {
      const { registry, stores, services } = setup_dirty_secondary();

      await registry.execute(ACTION_IDS.tab_toggle_split);

      expect(services.note.save_note).toHaveBeenCalledWith(
        null,
        true,
        "secondary",
      );
      expect(stores.tab.is_split).toBe(false);
      expect(stores.tab.tabs.find((t) => t.id === "b.md")?.is_dirty).toBe(
        false,
      );
      expect(stores.tab.get_cached_note("b.md")).toBeNull();
    });

    it("keeps the secondary edit in the tab when unsplitting with autosave off", async () => {
      const { registry, stores } = setup_dirty_secondary();
      stores.ui.editor_settings.autosave_enabled = false;

      await registry.execute(ACTION_IDS.tab_toggle_split);

      expect(stores.tab.is_split).toBe(false);
      expect(stores.tab.get_cached_note("b.md")?.markdown).toBe(
        "edited in the side pane",
      );
      expect(stores.tab.tabs.find((t) => t.id === "b.md")?.is_dirty).toBe(true);
    });

    it("keeps the displaced secondary edit when another note opens to the side", async () => {
      const { registry, stores } = setup_dirty_secondary();
      stores.ui.editor_settings.autosave_enabled = false;
      stores.tab.set_active_pane("primary");

      await registry.execute(ACTION_IDS.tab_open_to_side, "c.md");

      expect(stores.tab.secondary_tab?.id).toBe(side("c.md"));
      expect(stores.tab.get_cached_note(B)?.markdown).toBe(
        "edited in the side pane",
      );
      expect(stores.tab.tabs.find((t) => t.id === B)?.is_dirty).toBe(true);
    });

    it.each([
      ["secondary", ["primary", "secondary"]],
      ["primary", ["secondary", "primary"]],
    ] as const)(
      "writes both buffers of a note open in both panes, focused pane (%s) last",
      async (focused_pane, expected_order) => {
        const { registry, stores, services } = setup_dirty_secondary();
        stores.tab.open_tab(np("a.md"), "A", "secondary");
        stores.editor.set_open_note({
          ...mock_open_note("a.md"),
          is_dirty: true,
        });
        services.note.secondary_open_note.mockReturnValue(edited_note("a.md"));
        stores.tab.set_dirty(side("a.md"), true);
        stores.tab.set_active_pane(focused_pane);
        await registry.execute(ACTION_IDS.tab_close, side("a.md"));
        services.note.save_note.mockClear();

        await registry.execute(ACTION_IDS.tab_confirm_close_save);

        expect(
          services.note.save_note.mock.calls.map((call: unknown[]) => call[2]),
        ).toEqual(expected_order);
      },
    );

    it("saves the primary copy when only it is dirty", async () => {
      const { registry, stores, services } = setup_dirty_secondary();
      stores.tab.open_tab(np("a.md"), "A", "secondary");
      stores.editor.set_open_note({
        ...mock_open_note("a.md"),
        is_dirty: true,
      });
      services.note.secondary_open_note.mockReturnValue(mock_open_note("a.md"));
      stores.tab.set_dirty(side("a.md"), true);
      await registry.execute(ACTION_IDS.tab_close, side("a.md"));
      services.note.save_note.mockClear();

      await registry.execute(ACTION_IDS.tab_confirm_close_save);

      expect(services.note.save_note).toHaveBeenCalledExactlyOnceWith(
        null,
        true,
        "primary",
        { raw: false },
      );
    });
  });

  describe("Settings tab", () => {
    function open_dirty_settings_tab() {
      const harness = create_tab_actions_harness();
      const { registry, stores } = harness;
      const settings_save = vi.fn(() => {
        stores.tab.set_dirty(SETTINGS_TAB_ID, false);
      });
      registry.register({
        id: ACTION_IDS.settings_save,
        label: "save",
        execute: settings_save,
      });
      stores.tab.open_tab(np("a.md"), "a");
      stores.editor.set_open_note({
        ...mock_open_note("a.md"),
        is_dirty: true,
      });
      stores.tab.open_settings_tab(SETTINGS_TAB_ID, SETTINGS_TAB_TITLE);
      stores.tab.set_dirty(SETTINGS_TAB_ID, true);
      return { ...harness, settings_save };
    }

    it("asks through the shared confirm before closing a dirty Settings tab", async () => {
      const { registry, stores } = open_dirty_settings_tab();

      await registry.execute(ACTION_IDS.tab_close);

      expect(stores.ui.tab_close_confirm).toMatchObject({
        open: true,
        tab_id: SETTINGS_TAB_ID,
        close_mode: "single",
      });
      expect(stores.tab.tabs.some((t) => t.id === SETTINGS_TAB_ID)).toBe(true);
    });

    it("saves the settings draft and closes the tab on Save", async () => {
      const { registry, stores, services, settings_save } =
        open_dirty_settings_tab();
      await registry.execute(ACTION_IDS.tab_close);

      await registry.execute(ACTION_IDS.tab_confirm_close_save);

      expect(settings_save).toHaveBeenCalledTimes(1);
      expect(services.note.save_note).not.toHaveBeenCalled();
      expect(stores.tab.tabs.some((t) => t.id === SETTINGS_TAB_ID)).toBe(false);
    });

    it("keeps the tab open when saving the settings draft fails", async () => {
      const { registry, stores } = open_dirty_settings_tab();
      registry.register({
        id: ACTION_IDS.settings_save,
        label: "save",
        execute: () => {
          stores.op.fail("settings.save", "disk full");
        },
      });
      await registry.execute(ACTION_IDS.tab_close);

      await registry.execute(ACTION_IDS.tab_confirm_close_save);

      expect(stores.tab.tabs.some((t) => t.id === SETTINGS_TAB_ID)).toBe(true);
    });

    it("closes the tab without saving after the user picks Discard", async () => {
      const { registry, stores, settings_save } = open_dirty_settings_tab();
      await registry.execute(ACTION_IDS.tab_close);

      await registry.execute(ACTION_IDS.tab_confirm_close_discard);

      expect(settings_save).not.toHaveBeenCalled();
      expect(stores.tab.tabs.some((t) => t.id === SETTINGS_TAB_ID)).toBe(false);
    });

    it("routes the save hotkey to the settings draft, not the hidden note", async () => {
      const { registry, services, settings_save } = open_dirty_settings_tab();

      await registry.execute(ACTION_IDS.note_request_save);

      expect(settings_save).toHaveBeenCalledTimes(1);
      expect(services.note.save_note).not.toHaveBeenCalled();
    });
  });
});
