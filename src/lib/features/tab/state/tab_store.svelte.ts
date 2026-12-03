import type { NotePath } from "$lib/shared/types/ids";
import type {
  Tab,
  TabId,
  TabEditorSnapshot,
  ClosedTabEntry,
  NavigationEntry,
  Pane,
  SplitDirection,
} from "$lib/features/tab/types/tab";
import type { OpenNoteState } from "$lib/shared/types/editor";
import {
  is_path_same_or_descendant,
  normalize_path_key,
  note_name_from_path,
  paths_equal_ignore_case,
} from "$lib/shared/utils/path";
import {
  empty_navigation_history,
  move_to,
  record_visit,
  remove_entry,
  type NavigationHistory,
} from "$lib/shared/utils/navigation_history";

const MAX_CLOSED_HISTORY = 10;

function conflict_path_key(note_path: NotePath): string {
  return note_path.toLowerCase();
}

export type ClosedTabsSnapshot = {
  tabs: Tab[];
  active_tab_id: TabId | null;
  active_pane: Pane;
  mru_order: TabId[];
  remaining_tab_ids: TabId[];
  remaining_active_tab_id: TabId | null;
};

export function tab_file_path(tab: Tab): string | null {
  if (tab.kind === "note") return tab.note_path;
  if (tab.kind === "document") return tab.file_path;
  return null;
}

function is_tab_under_path(tab: Tab, path: string): boolean {
  const tab_path = tab_file_path(tab);
  if (tab_path === null) return false;
  return is_path_same_or_descendant(
    normalize_path_key(tab_path),
    normalize_path_key(path),
  );
}

function is_same_navigation_entry(
  a: NavigationEntry,
  b: NavigationEntry,
): boolean {
  return a.tab_id === b.tab_id;
}

export class TabStore {
  tabs = $state<Tab[]>([]);
  #active_tab_id = $state<TabId | null>(null);
  navigation_history = $state.raw<NavigationHistory<NavigationEntry>>(
    empty_navigation_history(),
  );
  active_pane = $state<Pane>("primary");
  split_direction = $state<SplitDirection>("horizontal");
  closed_tab_history = $state<ClosedTabEntry[]>([]);
  editor_snapshots = $state<Map<TabId, TabEditorSnapshot>>(new Map());
  note_cache = $state<Map<TabId, OpenNoteState>>(new Map());
  conflicted_note_paths = $state<Map<string, NotePath>>(new Map());
  mru_order = $state<TabId[]>([]);

  get active_tab_id(): TabId | null {
    return this.#active_tab_id;
  }

  // Every activation path assigns here, so this is the one place a visit is
  // recorded. A history jump moves the cursor first, which makes the visit it
  // causes equal to the current entry: record_visit then leaves it alone.
  set active_tab_id(tab_id: TabId | null) {
    this.#active_tab_id = tab_id;
    if (tab_id === null) return;
    const tab = this.tabs.find((t) => t.id === tab_id);
    this.navigation_history = record_visit(
      this.navigation_history,
      { tab_id, note_path: tab?.kind === "note" ? tab.note_path : null },
      is_same_navigation_entry,
    );
  }

  move_navigation_cursor(index: number) {
    this.navigation_history = move_to(this.navigation_history, index);
  }

  remove_navigation_entry(index: number) {
    this.navigation_history = remove_entry(
      this.navigation_history,
      index,
      is_same_navigation_entry,
    );
  }

  get active_tab(): Tab | null {
    if (!this.active_tab_id) return null;
    return this.tabs.find((t) => t.id === this.active_tab_id) ?? null;
  }

  get has_tabs(): boolean {
    return this.tabs.length > 0;
  }

  get active_tab_index(): number {
    if (!this.active_tab_id) return -1;
    return this.tabs.findIndex((t) => t.id === this.active_tab_id);
  }

  get mru_previous_tab_id(): TabId | null {
    return this.mru_order[1] ?? null;
  }

  get secondary_tab(): Tab | null {
    return this.tabs.find((t) => t.pane === "secondary") ?? null;
  }

  get is_split(): boolean {
    return this.secondary_tab !== null;
  }

  private move_to_front_mru(tab_id: TabId) {
    const next = this.mru_order.filter((id) => id !== tab_id);
    this.mru_order = [tab_id, ...next];
  }

  private remove_conflicts(note_paths: NotePath[]) {
    if (note_paths.length === 0) return;

    const keys_to_remove = new Set(note_paths.map(conflict_path_key));
    const next = new Map(
      [...this.conflicted_note_paths].filter(
        ([key]) => !keys_to_remove.has(key),
      ),
    );
    if (next.size === this.conflicted_note_paths.size) return;
    this.conflicted_note_paths = next;
  }

  find_tab_by_path(note_path: NotePath): Tab | null {
    return (
      this.tabs.find(
        (t) =>
          t.kind === "note" && paths_equal_ignore_case(t.note_path, note_path),
      ) ?? null
    );
  }

  open_tab(note_path: NotePath, title: string): Tab {
    const existing = this.find_tab_by_path(note_path);
    if (existing) {
      this.active_tab_id = existing.id;
      this.move_to_front_mru(existing.id);
      return existing;
    }

    const tab: Tab = {
      kind: "note",
      id: note_path,
      note_path,
      title,
      is_pinned: false,
      is_dirty: false,
      pane: "primary",
    };

    this.tabs = [...this.tabs, tab];
    this.active_tab_id = tab.id;
    this.mru_order = [tab.id, ...this.mru_order];
    return tab;
  }

  open_document_tab(file_path: string, title: string, file_type: string): Tab {
    const existing = this.tabs.find(
      (t) => t.kind === "document" && t.file_path === file_path,
    );
    if (existing) {
      this.active_tab_id = existing.id;
      this.move_to_front_mru(existing.id);
      return existing;
    }

    const tab: Tab = {
      kind: "document",
      id: file_path,
      file_path,
      file_type,
      title,
      is_pinned: false,
      is_dirty: false,
      pane: "primary",
    };

    this.tabs = [...this.tabs, tab];
    this.active_tab_id = tab.id;
    this.mru_order = [tab.id, ...this.mru_order];
    return tab;
  }

  open_graph_tab(tab_id: string, title: string): Tab {
    const existing = this.tabs.find((t) => t.id === tab_id);
    if (existing) {
      this.active_tab_id = existing.id;
      this.move_to_front_mru(existing.id);
      return existing;
    }

    const tab: Tab = {
      kind: "graph",
      id: tab_id,
      view_mode: "vault",
      title,
      is_pinned: false,
      is_dirty: false,
      pane: "primary",
    };

    this.tabs = [...this.tabs, tab];
    this.active_tab_id = tab.id;
    this.mru_order = [tab.id, ...this.mru_order];
    return tab;
  }

  open_bases_tab(tab_id: string, title: string): Tab {
    const existing = this.tabs.find((t) => t.id === tab_id);
    if (existing) {
      this.active_tab_id = existing.id;
      this.move_to_front_mru(existing.id);
      return existing;
    }

    const tab: Tab = {
      kind: "bases",
      id: tab_id,
      title,
      is_pinned: false,
      is_dirty: false,
      pane: "primary",
    };

    this.tabs = [...this.tabs, tab];
    this.active_tab_id = tab.id;
    this.mru_order = [tab.id, ...this.mru_order];
    return tab;
  }

  open_search_graph_tab(tab_id: string, title: string, query: string): Tab {
    const existing = this.tabs.find((t) => t.id === tab_id);
    if (existing) {
      this.active_tab_id = existing.id;
      this.move_to_front_mru(existing.id);
      return existing;
    }

    const tab: Tab = {
      kind: "search_graph",
      id: tab_id,
      query,
      title,
      is_pinned: false,
      is_dirty: false,
      pane: "primary",
    };

    this.tabs = [...this.tabs, tab];
    this.active_tab_id = tab.id;
    this.mru_order = [tab.id, ...this.mru_order];
    return tab;
  }

  open_assistant_session_tab(
    tab_id: string,
    title: string,
    session_id: string,
  ): Tab {
    const existing = this.tabs.find((t) => t.id === tab_id);
    if (existing) {
      this.active_tab_id = existing.id;
      this.move_to_front_mru(existing.id);
      return existing;
    }

    const tab: Tab = {
      kind: "assistant_session",
      id: tab_id,
      session_id,
      title,
      is_pinned: false,
      is_dirty: false,
      pane: "primary",
    };

    this.tabs = [...this.tabs, tab];
    this.active_tab_id = tab.id;
    this.mru_order = [tab.id, ...this.mru_order];
    return tab;
  }

  open_assistant_proposals_tab(tab_id: string, title: string): Tab {
    const existing = this.tabs.find((t) => t.id === tab_id);
    if (existing) {
      this.active_tab_id = existing.id;
      this.move_to_front_mru(existing.id);
      return existing;
    }

    const tab: Tab = {
      kind: "assistant_proposals",
      id: tab_id,
      title,
      is_pinned: false,
      is_dirty: false,
      pane: "primary",
    };

    this.tabs = [...this.tabs, tab];
    this.active_tab_id = tab.id;
    this.mru_order = [tab.id, ...this.mru_order];
    return tab;
  }

  open_settings_tab(tab_id: string, title: string): Tab {
    this.active_pane = "primary";
    const existing = this.tabs.find((t) => t.id === tab_id);
    if (existing) {
      this.active_tab_id = existing.id;
      this.move_to_front_mru(existing.id);
      return existing;
    }

    const tab: Tab = {
      kind: "settings",
      id: tab_id,
      title,
      is_pinned: false,
      is_dirty: false,
      pane: "primary",
    };

    this.tabs = [...this.tabs, tab];
    this.active_tab_id = tab.id;
    this.mru_order = [tab.id, ...this.mru_order];
    return tab;
  }

  activate_tab(tab_id: TabId) {
    const tab = this.tabs.find((t) => t.id === tab_id);
    if (!tab) return;
    this.active_tab_id = tab_id;
    this.move_to_front_mru(tab_id);
  }

  close_tab(tab_id: TabId): TabId | null {
    const index = this.tabs.findIndex((t) => t.id === tab_id);
    if (index === -1) return this.active_tab_id;
    const closing_tab = this.tabs[index];
    if (closing_tab && closing_tab.pane === "secondary") {
      this.active_pane = "primary";
    }
    if (closing_tab && closing_tab.kind === "note") {
      this.clear_conflict(closing_tab.note_path);
    }

    this.editor_snapshots = new Map(
      [...this.editor_snapshots].filter(([id]) => id !== tab_id),
    );
    this.note_cache = new Map(
      [...this.note_cache].filter(([id]) => id !== tab_id),
    );

    this.mru_order = this.mru_order.filter((id) => id !== tab_id);

    const was_active = this.active_tab_id === tab_id;
    this.tabs = this.tabs.filter((t) => t.id !== tab_id);

    if (!was_active) return this.active_tab_id;

    if (this.tabs.length === 0) {
      this.active_tab_id = null;
      return null;
    }

    const closing_pane = closing_tab?.pane ?? "primary";
    const same_pane_next = this.mru_order
      .map((id) => this.tabs.find((t) => t.id === id))
      .find((t) => t?.pane === closing_pane);
    const mru_next = this.mru_order[0];
    const next_tab =
      same_pane_next ??
      (mru_next ? (this.tabs.find((t) => t.id === mru_next) ?? null) : null);

    if (next_tab) {
      this.active_tab_id = next_tab.id;
      this.active_pane = next_tab.pane;
    } else {
      const next_index = Math.min(index, this.tabs.length - 1);
      const fallback = this.tabs[next_index];
      this.active_tab_id = fallback?.id ?? null;
      this.active_pane = fallback?.pane ?? "primary";
    }
    return this.active_tab_id;
  }

  close_other_tabs(keep_tab_id: TabId) {
    const kept = this.tabs.filter((t) => t.id === keep_tab_id || t.is_pinned);
    const removed_tabs = this.tabs.filter(
      (t) => t.id !== keep_tab_id && !t.is_pinned,
    );
    const removed_ids = new Set(removed_tabs.map((t) => t.id));

    this.editor_snapshots = new Map(
      [...this.editor_snapshots].filter(([id]) => !removed_ids.has(id)),
    );
    this.note_cache = new Map(
      [...this.note_cache].filter(([id]) => !removed_ids.has(id)),
    );
    this.mru_order = this.mru_order.filter((id) => !removed_ids.has(id));
    this.remove_conflicts(
      removed_tabs
        .filter((t): t is Tab & { kind: "note" } => t.kind === "note")
        .map((t) => t.note_path),
    );
    this.tabs = kept;
    this.active_tab_id = keep_tab_id;
  }

  close_tabs_to_right(tab_id: TabId) {
    const index = this.tabs.findIndex((t) => t.id === tab_id);
    if (index === -1) return;

    const kept = this.tabs.filter((t, i) => i <= index || t.is_pinned);
    const removed_tabs = this.tabs.filter((t, i) => i > index && !t.is_pinned);
    const removed_ids = new Set(removed_tabs.map((t) => t.id));

    this.editor_snapshots = new Map(
      [...this.editor_snapshots].filter(([id]) => !removed_ids.has(id)),
    );
    this.note_cache = new Map(
      [...this.note_cache].filter(([id]) => !removed_ids.has(id)),
    );
    this.mru_order = this.mru_order.filter((id) => !removed_ids.has(id));
    this.remove_conflicts(
      removed_tabs
        .filter((t): t is Tab & { kind: "note" } => t.kind === "note")
        .map((t) => t.note_path),
    );
    this.tabs = kept;

    if (this.active_tab_id && removed_ids.has(this.active_tab_id)) {
      this.active_tab_id = tab_id;
    }
  }

  close_all_tabs() {
    this.tabs = [];
    this.active_tab_id = null;
    this.active_pane = "primary";
    this.editor_snapshots = new Map();
    this.note_cache = new Map();
    this.conflicted_note_paths = new Map();
    this.mru_order = [];
  }

  set_search_graph_query(tab_id: TabId, query: string, title: string) {
    const tab = this.tabs.find((t) => t.id === tab_id);
    if (tab?.kind !== "search_graph") return;
    if (tab.query === query && tab.title === title) return;
    this.tabs = this.tabs.map((t) =>
      t.id === tab_id ? { ...t, query, title } : t,
    );
  }

  set_dirty(tab_id: TabId, is_dirty: boolean) {
    const tab = this.tabs.find((t) => t.id === tab_id);
    if (!tab) return;
    if (tab.is_dirty === is_dirty) return;
    if (!is_dirty && tab.kind === "note") {
      this.clear_conflict(tab.note_path);
    }
    this.tabs = this.tabs.map((t) =>
      t.id === tab_id ? { ...t, is_dirty } : t,
    );
  }

  mark_conflict(note_path: NotePath) {
    const key = conflict_path_key(note_path);
    if (this.conflicted_note_paths.has(key)) return;
    const next = new Map(this.conflicted_note_paths);
    next.set(key, note_path);
    this.conflicted_note_paths = next;
  }

  clear_conflict(note_path: NotePath) {
    const key = conflict_path_key(note_path);
    if (!this.conflicted_note_paths.has(key)) return;
    const next = new Map(this.conflicted_note_paths);
    next.delete(key);
    this.conflicted_note_paths = next;
  }

  has_conflict(note_path: NotePath): boolean {
    return this.conflicted_note_paths.has(conflict_path_key(note_path));
  }

  set_snapshot(tab_id: TabId, snapshot: TabEditorSnapshot) {
    const next = new Map(this.editor_snapshots);
    next.set(tab_id, snapshot);
    this.editor_snapshots = next;
  }

  get_snapshot(tab_id: TabId): TabEditorSnapshot | null {
    return this.editor_snapshots.get(tab_id) ?? null;
  }

  set_cached_note(tab_id: TabId, note: OpenNoteState) {
    const next = new Map(this.note_cache);
    next.set(tab_id, note);
    this.note_cache = next;
  }

  get_cached_note(tab_id: TabId): OpenNoteState | null {
    return this.note_cache.get(tab_id) ?? null;
  }

  clear_cached_note(tab_id: TabId) {
    if (!this.note_cache.has(tab_id)) return;
    const next = new Map([...this.note_cache].filter(([id]) => id !== tab_id));
    this.note_cache = next;
  }

  invalidate_cache_by_path(note_path: NotePath) {
    const tab_ids = this.tabs
      .filter(
        (t) =>
          t.kind === "note" && paths_equal_ignore_case(t.note_path, note_path),
      )
      .map((t) => t.id);
    if (tab_ids.length === 0) return;
    const ids_to_clear = new Set(tab_ids);
    this.note_cache = new Map(
      [...this.note_cache].filter(([id]) => !ids_to_clear.has(id)),
    );
  }

  pin_tab(tab_id: TabId) {
    const tab = this.tabs.find((t) => t.id === tab_id);
    if (!tab || tab.is_pinned) return;

    const updated = { ...tab, is_pinned: true };
    const others = this.tabs.filter((t) => t.id !== tab_id);
    const pinned = others.filter((t) => t.is_pinned);
    const unpinned = others.filter((t) => !t.is_pinned);
    this.tabs = [...pinned, updated, ...unpinned];
  }

  unpin_tab(tab_id: TabId) {
    const tab = this.tabs.find((t) => t.id === tab_id);
    if (!tab || !tab.is_pinned) return;

    const updated = { ...tab, is_pinned: false };
    const others = this.tabs.filter((t) => t.id !== tab_id);
    const pinned = others.filter((t) => t.is_pinned);
    const unpinned = others.filter((t) => !t.is_pinned);
    this.tabs = [...pinned, updated, ...unpinned];
  }

  update_tab_path(old_path: NotePath, new_path: NotePath, file_type?: string) {
    const document = this.tabs.find(
      (tab) => tab.kind === "document" && tab.file_path === old_path,
    );
    if (document?.kind === "document") {
      this.tabs = this.tabs.map((tab) =>
        tab.id === document.id && tab.kind === "document"
          ? {
              ...tab,
              id: new_path,
              file_path: new_path,
              title: note_name_from_path(new_path),
              file_type: file_type ?? document.file_type,
            }
          : tab,
      );
      if (this.active_tab_id === document.id) this.active_tab_id = new_path;
      this.mru_order = this.mru_order.map((id) =>
        id === document.id ? new_path : id,
      );

      return;
    }
    const tab = this.find_tab_by_path(old_path);
    if (!tab || tab.kind !== "note") return;

    const new_title = note_name_from_path(new_path);
    this.tabs = this.tabs.map((t) =>
      t.id === tab.id && t.kind === "note"
        ? { ...t, id: new_path, note_path: new_path, title: new_title }
        : t,
    );

    if (this.active_tab_id === old_path) {
      this.active_tab_id = new_path;
    }

    if (this.has_conflict(old_path)) {
      this.clear_conflict(old_path);
      this.mark_conflict(new_path);
    }

    const snapshot = this.editor_snapshots.get(old_path);
    if (snapshot) {
      const next = new Map(
        [...this.editor_snapshots].filter(([id]) => id !== old_path),
      );
      next.set(new_path, snapshot);
      this.editor_snapshots = next;
    }

    const cached_note = this.note_cache.get(old_path);
    if (cached_note) {
      const next = new Map(
        [...this.note_cache].filter(([id]) => id !== old_path),
      );
      next.set(new_path, cached_note);
      this.note_cache = next;
    }

    this.mru_order = this.mru_order.map((id) =>
      id === old_path ? new_path : id,
    );
  }

  update_tab_path_prefix(old_prefix: string, new_prefix: string) {
    let active_changed = false;
    let new_active_id = this.active_tab_id;
    const renames = new Map<string, string>();
    const conflict_renames: [NotePath, NotePath][] = [];

    const lower_prefix = old_prefix.toLowerCase();
    this.tabs = this.tabs.map((t) => {
      if (t.kind !== "note") return t;
      const lower_path = t.note_path.toLowerCase();
      if (!lower_path.startsWith(lower_prefix)) return t;
      const new_path =
        `${new_prefix}${t.note_path.slice(old_prefix.length)}` as NotePath;
      const new_title = note_name_from_path(new_path);
      if (this.active_tab_id === t.id) {
        active_changed = true;
        new_active_id = new_path;
      }
      renames.set(t.id, new_path);
      if (this.has_conflict(t.note_path)) {
        conflict_renames.push([t.note_path, new_path]);
      }
      return { ...t, id: new_path, note_path: new_path, title: new_title };
    });

    if (active_changed) {
      this.active_tab_id = new_active_id;
    }

    if (renames.size > 0) {
      const next = new Map(
        [...this.editor_snapshots].filter(([id]) => !renames.has(id)),
      );
      for (const [old_id, new_id] of renames) {
        const snapshot = this.editor_snapshots.get(old_id);
        if (snapshot) next.set(new_id, snapshot);
      }
      this.editor_snapshots = next;

      const next_cache = new Map(
        [...this.note_cache].filter(([id]) => !renames.has(id)),
      );
      for (const [old_id, new_id] of renames) {
        const cached = this.note_cache.get(old_id);
        if (cached) next_cache.set(new_id, cached);
      }
      this.note_cache = next_cache;

      this.mru_order = this.mru_order.map((id) => renames.get(id) ?? id);
    }

    for (const [old_path, new_path] of conflict_renames) {
      this.clear_conflict(old_path);
      this.mark_conflict(new_path);
    }
  }

  remove_tab_by_path(note_path: NotePath): TabId | null {
    const tab = this.find_tab_by_path(note_path);
    if (!tab) return this.active_tab_id;
    return this.close_tab(tab.id);
  }

  dirty_tabs_under_path(path: string): Tab[] {
    return this.tabs.filter(
      (tab) => tab.is_dirty && is_tab_under_path(tab, path),
    );
  }

  close_tabs_under_path(path: string): ClosedTabsSnapshot | null {
    const closing = this.tabs.filter((tab) => is_tab_under_path(tab, path));
    if (closing.length === 0) return null;

    const before = {
      tabs: this.tabs,
      active_tab_id: this.active_tab_id,
      active_pane: this.active_pane,
      mru_order: this.mru_order,
    };
    // The active tab closes last so its successor is picked from the survivors
    // and is the only visit recorded in navigation history.
    const active_last = [
      ...closing.filter((tab) => tab.id !== this.active_tab_id),
      ...closing.filter((tab) => tab.id === this.active_tab_id),
    ];
    for (const tab of active_last) {
      this.close_tab(tab.id);
    }
    return {
      ...before,
      remaining_tab_ids: this.tabs.map((tab) => tab.id),
      remaining_active_tab_id: this.active_tab_id,
    };
  }

  // Restores only onto the exact tab set the close left behind: once the user
  // has opened, closed or switched tabs, reopening would override their choice.
  restore_closed_tabs(snapshot: ClosedTabsSnapshot): boolean {
    const is_unchanged =
      this.active_tab_id === snapshot.remaining_active_tab_id &&
      this.tabs.length === snapshot.remaining_tab_ids.length &&
      this.tabs.every((tab, i) => tab.id === snapshot.remaining_tab_ids[i]);
    if (!is_unchanged) return false;

    const current = new Map(this.tabs.map((tab) => [tab.id, tab]));
    this.tabs = snapshot.tabs.map(
      (tab) => current.get(tab.id) ?? { ...tab, is_dirty: false },
    );
    this.active_tab_id = snapshot.active_tab_id;
    this.active_pane = snapshot.active_pane;
    this.mru_order = snapshot.mru_order;
    return true;
  }

  reorder_tab(from_index: number, to_index: number) {
    if (from_index === to_index) return;
    if (from_index < 0 || from_index >= this.tabs.length) return;
    if (to_index < 0 || to_index >= this.tabs.length) return;

    const from_tab = this.tabs[from_index];
    const to_tab = this.tabs[to_index];
    if (!from_tab || !to_tab) return;
    if (from_tab.is_pinned !== to_tab.is_pinned) return;

    const next = [...this.tabs];
    next.splice(from_index, 1);
    next.splice(to_index, 0, from_tab);
    this.tabs = next;
  }

  move_tab_left(tab_id: TabId) {
    const index = this.tabs.findIndex((t) => t.id === tab_id);
    if (index <= 0) return;
    this.reorder_tab(index, index - 1);
  }

  move_tab_right(tab_id: TabId) {
    const index = this.tabs.findIndex((t) => t.id === tab_id);
    if (index === -1 || index >= this.tabs.length - 1) return;
    this.reorder_tab(index, index + 1);
  }

  push_closed_history(entry: ClosedTabEntry) {
    this.closed_tab_history = [
      entry,
      ...this.closed_tab_history.slice(0, MAX_CLOSED_HISTORY - 1),
    ];
  }

  pop_closed_history(): ClosedTabEntry | null {
    if (this.closed_tab_history.length === 0) return null;
    const entry = this.closed_tab_history[0];
    if (!entry) return null;
    this.closed_tab_history = this.closed_tab_history.slice(1);
    return entry;
  }

  find_evictable_tab(): Tab | null {
    return (
      this.tabs.find(
        (t) => !t.is_pinned && !t.is_dirty && t.id !== this.active_tab_id,
      ) ?? null
    );
  }

  get_dirty_tabs(): Tab[] {
    return this.tabs.filter((t) => t.is_dirty);
  }

  open_to_side(tab_id: TabId) {
    const tab = this.tabs.find((t) => t.id === tab_id);
    if (!tab) return;
    const current_secondary = this.secondary_tab;
    this.tabs = this.tabs.map((t) => {
      if (t.id === tab_id) return { ...t, pane: "secondary" as Pane };
      if (current_secondary && t.id === current_secondary.id)
        return { ...t, pane: "primary" as Pane };
      return t;
    });
    this.active_pane = "secondary";
  }

  unseat_secondary() {
    const secondary = this.secondary_tab;
    if (!secondary) return;
    this.tabs = this.tabs.map((t) =>
      t.id === secondary.id ? { ...t, pane: "primary" as Pane } : t,
    );
    this.active_pane = "primary";
  }

  set_active_pane(pane: Pane) {
    this.active_pane = pane;
  }

  toggle_split_direction() {
    this.split_direction =
      this.split_direction === "horizontal" ? "vertical" : "horizontal";
  }

  restore_tabs(tabs: Tab[], active_tab_id: TabId | null) {
    this.tabs = tabs;
    this.conflicted_note_paths = new Map();
    const first_tab = tabs[0];
    const resolved_active_id =
      active_tab_id && tabs.some((t) => t.id === active_tab_id)
        ? active_tab_id
        : first_tab
          ? first_tab.id
          : null;
    this.active_tab_id = resolved_active_id;

    const tab_ids = tabs.map((t) => t.id);
    this.mru_order = resolved_active_id
      ? [
          resolved_active_id,
          ...tab_ids.filter((id) => id !== resolved_active_id),
        ]
      : tab_ids;
  }

  reset() {
    this.tabs = [];
    this.active_tab_id = null;
    this.active_pane = "primary";
    this.split_direction = "horizontal";
    this.closed_tab_history = [];
    this.editor_snapshots = new Map();
    this.note_cache = new Map();
    this.conflicted_note_paths = new Map();
    this.mru_order = [];
    this.navigation_history = empty_navigation_history();
  }
}
