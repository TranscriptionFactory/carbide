import type { VaultSettingsPort } from "$lib/features/vault";
import type { VaultStore } from "$lib/features/vault";
import {
  pane_tab_id,
  tab_file_path,
  type TabStore,
} from "$lib/features/tab/state/tab_store.svelte";
import type { NotesStore } from "$lib/features/note";
import type { NoteService } from "$lib/features/note";
import type { Tab, PersistedTabState } from "$lib/features/tab/types/tab";
import type { NotePath, VaultId } from "$lib/shared/types/ids";
import {
  note_name_from_path,
  paths_equal_ignore_case,
} from "$lib/shared/utils/path";
import { to_open_note_state } from "$lib/shared/types/editor";
import { create_logger } from "$lib/shared/utils/logger";
import {
  GRAPH_TAB_ID,
  GRAPH_TAB_TITLE,
  search_graph_tab_title,
} from "$lib/features/graph";
import { BASES_TAB_ID, BASES_TAB_TITLE } from "$lib/features/bases";
import {
  assistant_session_tab_id,
  ASSISTANT_SESSION_TAB_TITLE,
} from "$lib/features/tab/domain/assistant_session_tab";
import {
  ASSISTANT_PROPOSALS_TAB_ID,
  ASSISTANT_PROPOSALS_TAB_TITLE,
} from "$lib/features/tab/domain/assistant_proposals_tab";
import {
  SETTINGS_TAB_ID,
  SETTINGS_TAB_TITLE,
} from "$lib/features/tab/domain/settings_tab";

const log = create_logger("tab_service");
const TABS_KEY = "open_tabs";

type NoteLoadFailure = { note_path: NotePath; error: unknown };

function persisted_active_path(
  tab: Tab | null,
  known_paths: Set<string>,
): string | null {
  if (!tab) return null;
  if (tab.kind === "note" && !known_paths.has(tab.note_path)) return null;
  return tab_file_path(tab) ?? tab.id;
}

export class TabService {
  private secondary_load_path: NotePath | null = null;
  // The store does not hold the saved tabs of this vault yet, so a save would
  // replace them.
  private vault_with_unrestored_tabs: VaultId | null = null;
  // The notes store lists only the loaded folders, and a restored tab can show
  // a note of a folder that is not loaded.
  private restored_note_paths: NotePath[] = [];

  constructor(
    private readonly vault_settings_port: VaultSettingsPort,
    private readonly vault_store: VaultStore,
    private readonly tab_store: TabStore,
    private readonly notes_store: NotesStore,
    private readonly note_service: NoteService,
  ) {}

  private get_active_vault_id(): VaultId | null {
    return this.vault_store.vault?.id ?? null;
  }

  private list_known_note_paths(): Set<string> {
    return new Set([
      ...this.notes_store.notes.map((note) => note.path),
      ...this.restored_note_paths,
    ]);
  }

  capture_tabs(): PersistedTabState {
    const known_paths = this.list_known_note_paths();
    const persistable_tabs = this.tab_store.tabs.filter((tab) => {
      if (tab.kind === "note") return known_paths.has(tab.note_path);
      return true;
    });

    return {
      tabs: persistable_tabs.map((tab) => {
        const snapshot = this.tab_store.get_snapshot(tab.id);
        const base = {
          is_pinned: tab.is_pinned,
          cursor: snapshot?.cursor ?? null,
          ...(tab.pane === "secondary" ? { pane: "secondary" as const } : {}),
        };
        if (tab.kind === "note") {
          return { ...base, kind: "note" as const, note_path: tab.note_path };
        }
        if (tab.kind === "graph") {
          return {
            ...base,
            kind: "graph" as const,
            view_mode: tab.view_mode,
            cursor: null,
          };
        }
        if (tab.kind === "search_graph") {
          return {
            ...base,
            kind: "search_graph" as const,
            id: tab.id,
            query: tab.query,
            cursor: null,
          };
        }
        if (tab.kind === "bases") {
          return {
            ...base,
            kind: "bases" as const,
            cursor: null,
          };
        }
        if (tab.kind === "assistant_session") {
          return {
            ...base,
            kind: "assistant_session" as const,
            session_id: tab.session_id,
            cursor: null,
          };
        }
        if (tab.kind === "assistant_proposals") {
          return {
            ...base,
            kind: "assistant_proposals" as const,
            cursor: null,
          };
        }
        if (tab.kind === "settings") {
          return {
            ...base,
            kind: "settings" as const,
            cursor: null,
          };
        }
        return {
          ...base,
          kind: "document" as const,
          file_path: tab.file_path,
          file_type: tab.file_type,
        };
      }),
      active_tab_path: persisted_active_path(
        this.tab_store.active_tab,
        known_paths,
      ),
      secondary_active_tab_path: persisted_active_path(
        this.tab_store.secondary_tab,
        known_paths,
      ),
      active_pane: this.tab_store.active_pane,
      split_direction: this.tab_store.split_direction,
    };
  }

  private restore_cursor_snapshots(
    tabs: Tab[],
    persisted_tabs: PersistedTabState["tabs"],
  ): void {
    for (const persisted_tab of persisted_tabs) {
      if (!persisted_tab.cursor) continue;

      const pane = persisted_tab.pane ?? "primary";
      const tab =
        persisted_tab.kind === "note"
          ? tabs.find(
              (t) =>
                t.kind === "note" &&
                t.pane === pane &&
                t.note_path === persisted_tab.note_path,
            )
          : persisted_tab.kind === "document"
            ? tabs.find(
                (t) =>
                  t.kind === "document" &&
                  t.file_path === persisted_tab.file_path,
              )
            : undefined;

      if (!tab) continue;

      this.tab_store.set_snapshot(tab.id, {
        scroll_fraction: 0,
        cursor: persisted_tab.cursor,
        cursor_offset: 0,
        markdown_cursor_offset: 0,
      });
    }
  }

  async save_tabs(): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || vault_id === this.vault_with_unrestored_tabs) return;

    const state = this.capture_tabs();

    try {
      await this.vault_settings_port.set_local_setting(
        vault_id,
        TABS_KEY,
        state,
      );
    } catch (error) {
      log.error("Save tabs failed", { error });
    }
  }

  sync_dirty_state(tab_id: string, is_dirty: boolean) {
    this.tab_store.set_dirty(tab_id, is_dirty);
  }

  mark_conflict(note_path: NotePath) {
    this.tab_store.mark_conflict(note_path);
  }

  clear_conflict(note_path: NotePath) {
    this.tab_store.clear_conflict(note_path);
  }

  has_conflict(note_path: NotePath): boolean {
    return this.tab_store.has_conflict(note_path);
  }

  invalidate_cache(note_path: NotePath) {
    this.tab_store.invalidate_cache_by_path(note_path);
  }

  remove_tab(note_path: NotePath) {
    this.keep_unsaved_side_note();
    this.tab_store.remove_tab_by_path(note_path);
  }

  // The side pane moves to the main pane when the last main tab goes. The main
  // editor then opens the note from the tab cache.
  private keep_unsaved_side_note() {
    const secondary = this.tab_store.secondary_tab;
    if (secondary?.kind !== "note") return;
    this.note_service.flush_secondary_note();
    const note = this.note_service.secondary_open_note();
    if (!note?.is_dirty || note.meta.path !== secondary.note_path) return;
    this.tab_store.set_cached_note(secondary.id, note);
    this.tab_store.set_dirty(secondary.id, true);
  }

  async load_secondary_note(): Promise<NoteLoadFailure | null> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return null;

    const secondary = this.tab_store.secondary_tab;
    if (!secondary || secondary.kind !== "note") return null;
    if (this.tab_store.get_cached_note(secondary.id)) return null;
    if (this.secondary_load_path === secondary.note_path) return null;

    this.secondary_load_path = secondary.note_path;
    try {
      const doc = await this.note_service.read_note(
        vault_id,
        secondary.note_path,
      );
      const current = this.tab_store.secondary_tab;
      if (!current || current.id !== secondary.id) return null;
      if (this.tab_store.get_cached_note(secondary.id)) return null;
      this.tab_store.set_cached_note(secondary.id, to_open_note_state(doc));
      return null;
    } catch (error) {
      log.error("Load secondary note failed", {
        note_path: secondary.note_path,
        error,
      });
      this.tab_store.close_tab(secondary.id);
      return { note_path: secondary.note_path, error };
    } finally {
      this.secondary_load_path = null;
    }
  }

  async reload_secondary_note(note_path: NotePath): Promise<void> {
    const vault_id = this.get_active_vault_id();
    const secondary = this.tab_store.secondary_tab;
    if (!vault_id || secondary?.kind !== "note") return;
    if (!paths_equal_ignore_case(secondary.note_path, note_path)) return;
    try {
      const doc = await this.note_service.read_note(vault_id, note_path);
      this.tab_store.invalidate_cache_by_path(note_path);
      this.tab_store.set_cached_note(secondary.id, to_open_note_state(doc));
    } catch (error) {
      log.error("Reload secondary note failed", { note_path, error });
    }
  }

  async load_tabs(): Promise<PersistedTabState | null> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return null;

    this.restored_note_paths = [];
    this.vault_with_unrestored_tabs = vault_id;
    const stored = await this.read_saved_tabs(vault_id);
    if (this.get_active_vault_id() !== vault_id) return null;
    if (!stored?.tabs.length) this.vault_with_unrestored_tabs = null;
    return stored;
  }

  private async read_saved_tabs(
    vault_id: VaultId,
  ): Promise<PersistedTabState | null> {
    try {
      const stored =
        await this.vault_settings_port.get_local_setting<PersistedTabState>(
          vault_id,
          TABS_KEY,
        );
      if (!stored || !Array.isArray(stored.tabs)) {
        return null;
      }
      return stored;
    } catch (error) {
      log.error("Load tabs failed", { error });
      return null;
    }
  }

  async restore_tabs(
    persisted: PersistedTabState,
  ): Promise<NoteLoadFailure | null> {
    const restored_tabs: Tab[] = persisted.tabs.flatMap((t): Tab[] => {
      const pane = t.pane ?? "primary";
      if (t.kind === "graph") {
        return [
          {
            kind: "graph" as const,
            id: GRAPH_TAB_ID,
            view_mode: "vault" as const,
            title: GRAPH_TAB_TITLE,
            is_pinned: Boolean(t.is_pinned),
            is_dirty: false,
            pane,
          },
        ];
      }
      if (t.kind === "search_graph") {
        const tab_id =
          typeof t.id === "string" && t.id !== ""
            ? t.id
            : `__search_graph__${crypto.randomUUID().slice(0, 8)}__`;
        return [
          {
            kind: "search_graph" as const,
            id: tab_id,
            query: t.query,
            title: search_graph_tab_title(t.query),
            is_pinned: Boolean(t.is_pinned),
            is_dirty: false,
            pane,
          },
        ];
      }
      if (t.kind === "bases") {
        return [
          {
            kind: "bases" as const,
            id: BASES_TAB_ID,
            title: BASES_TAB_TITLE,
            is_pinned: Boolean(t.is_pinned),
            is_dirty: false,
            pane,
          },
        ];
      }
      if (t.kind === "assistant_session") {
        if (typeof t.session_id !== "string" || t.session_id === "") return [];
        return [
          {
            kind: "assistant_session" as const,
            id: assistant_session_tab_id(t.session_id),
            session_id: t.session_id,
            title: ASSISTANT_SESSION_TAB_TITLE,
            is_pinned: Boolean(t.is_pinned),
            is_dirty: false,
            pane,
          },
        ];
      }
      if (t.kind === "assistant_proposals") {
        return [
          {
            kind: "assistant_proposals" as const,
            id: ASSISTANT_PROPOSALS_TAB_ID,
            title: ASSISTANT_PROPOSALS_TAB_TITLE,
            is_pinned: Boolean(t.is_pinned),
            is_dirty: false,
            pane,
          },
        ];
      }
      if (t.kind === "settings") {
        return [
          {
            kind: "settings" as const,
            id: SETTINGS_TAB_ID,
            title: SETTINGS_TAB_TITLE,
            is_pinned: Boolean(t.is_pinned),
            is_dirty: false,
            pane: "primary" as const,
          },
        ];
      }
      if (t.kind === "document") {
        if (typeof t.file_path !== "string") return [];
        return [
          {
            kind: "document" as const,
            id: t.file_path,
            file_path: t.file_path,
            file_type: t.file_type ?? "",
            title: t.file_path.split("/").pop() ?? t.file_path,
            is_pinned: Boolean(t.is_pinned),
            is_dirty: false,
            pane,
          },
        ];
      }
      if (typeof t.note_path !== "string" || !t.note_path.endsWith(".md")) {
        return [];
      }
      return [
        {
          kind: "note" as const,
          id: pane_tab_id(pane, t.note_path),
          note_path: t.note_path,
          title: note_name_from_path(t.note_path),
          is_pinned: Boolean(t.is_pinned),
          is_dirty: false,
          pane,
        },
      ];
    });

    this.vault_with_unrestored_tabs = null;
    if (restored_tabs.length === 0) return null;

    this.restored_note_paths = restored_tabs.flatMap((tab) =>
      tab.kind === "note" ? [tab.note_path] : [],
    );
    this.tab_store.restore_tabs(
      restored_tabs,
      persisted.active_tab_path,
      persisted.secondary_active_tab_path
        ? pane_tab_id("secondary", persisted.secondary_active_tab_path)
        : null,
    );
    if (persisted.active_pane) {
      this.tab_store.set_active_pane(persisted.active_pane);
    }
    if (persisted.split_direction) {
      this.tab_store.split_direction = persisted.split_direction;
    }
    this.restore_cursor_snapshots(restored_tabs, persisted.tabs);

    const active_tab = this.tab_store.active_tab;
    if (active_tab?.kind !== "note") return null;

    const result = await this.note_service.open_note(
      active_tab.note_path,
      false,
    );
    if (result.status === "not_found") {
      this.tab_store.remove_tab_by_path(active_tab.note_path);
    }
    return result.status === "failed"
      ? { note_path: active_tab.note_path, error: result.error }
      : null;
  }
}
