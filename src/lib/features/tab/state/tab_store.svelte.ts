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
  is_moved_with,
  is_path_same_or_descendant,
  normalize_path_key,
  note_name_from_path,
  paths_equal_ignore_case,
  type IsStoredPath,
} from "$lib/shared/utils/path";
import {
  empty_navigation_history,
  move_to,
  record_visit,
  remove_entry,
  type NavigationHistory,
} from "$lib/shared/utils/navigation_history";

const MAX_CLOSED_HISTORY = 10;
const SECONDARY_TAB_ID_PREFIX = "secondary:";

type DistributiveOmit<T, K extends PropertyKey> = T extends unknown
  ? Omit<T, K>
  : never;
type TabSpec = DistributiveOmit<Tab, "is_pinned" | "is_dirty" | "pane">;
type NoteTab = Tab & { kind: "note" };

function conflict_path_key(note_path: NotePath): string {
  return note_path.toLowerCase();
}

export type ClosedTabsSnapshot = {
  tabs: Tab[];
  active_tab_id: TabId | null;
  secondary_active_tab_id: TabId | null;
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

// A note can be open in both panes, so the secondary copy needs its own id.
export function pane_tab_id(pane: Pane, base_id: string): TabId {
  return pane === "secondary"
    ? `${SECONDARY_TAB_ID_PREFIX}${base_id}`
    : base_id;
}

export function other_pane(pane: Pane): Pane {
  return pane === "primary" ? "secondary" : "primary";
}

export function can_open_in_secondary(tab: Tab): tab is NoteTab {
  return tab.kind === "note";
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

function rekey_map<V>(
  map: Map<TabId, V>,
  renames: Map<TabId, TabId>,
): Map<TabId, V> {
  return new Map([...map].map(([id, value]) => [renames.get(id) ?? id, value]));
}

function insert_in_group(
  tabs: Tab[],
  tab: Tab,
  before_id: TabId | null,
): Tab[] {
  const before_index = tabs.findIndex((t) => t.id === before_id);
  const before = tabs[before_index];
  if (before && before.is_pinned === tab.is_pinned) {
    return [...tabs.slice(0, before_index), tab, ...tabs.slice(before_index)];
  }
  const pinned = tabs.filter((t) => t.is_pinned);
  const unpinned = tabs.filter((t) => !t.is_pinned);
  return tab.is_pinned
    ? [...pinned, tab, ...unpinned]
    : [...pinned, ...unpinned, tab];
}

export class TabStore {
  #tabs = $state<Tab[]>([]);
  #active_ids = $state<Record<Pane, TabId | null>>({
    primary: null,
    secondary: null,
  });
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

  // Primary tabs first, then secondary: each pane's order is its filter order.
  get tabs(): Tab[] {
    return this.#tabs;
  }

  set tabs(next: Tab[]) {
    this.#tabs = [
      ...next.filter((t) => t.pane === "primary"),
      ...next.filter((t) => t.pane === "secondary"),
    ];
  }

  // The primary pane's active tab: what the primary editor shows.
  get active_tab_id(): TabId | null {
    return this.#active_ids.primary;
  }

  // Every primary activation path assigns here, so this is the one place a
  // visit is recorded. A history jump moves the cursor first, which makes the
  // visit it causes equal to the current entry: record_visit then leaves it.
  set active_tab_id(tab_id: TabId | null) {
    this.#active_ids.primary = tab_id;
    if (tab_id === null) return;
    const tab = this.#tabs.find((t) => t.id === tab_id);
    this.navigation_history = record_visit(
      this.navigation_history,
      { tab_id, note_path: tab?.kind === "note" ? tab.note_path : null },
      is_same_navigation_entry,
    );
  }

  get secondary_active_tab_id(): TabId | null {
    return this.#active_ids.secondary;
  }

  active_tab_id_of(pane: Pane): TabId | null {
    return this.#active_ids[pane];
  }

  private set_active(pane: Pane, tab_id: TabId | null) {
    if (pane === "primary") {
      this.active_tab_id = tab_id;
    } else {
      this.#active_ids.secondary = tab_id;
    }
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

  pane_tabs(pane: Pane): Tab[] {
    return this.#tabs.filter((t) => t.pane === pane);
  }

  active_tab_of(pane: Pane): Tab | null {
    const id = this.#active_ids[pane];
    if (!id) return null;
    return this.#tabs.find((t) => t.id === id) ?? null;
  }

  get active_tab(): Tab | null {
    return this.active_tab_of("primary");
  }

  get secondary_tab(): Tab | null {
    return this.active_tab_of("secondary");
  }

  get focused_tab(): Tab | null {
    return this.active_tab_of(this.active_pane);
  }

  get has_tabs(): boolean {
    return this.#tabs.length > 0;
  }

  get is_split(): boolean {
    return this.#tabs.some((t) => t.pane === "secondary");
  }

  mru_previous_tab_id_in(pane: Pane): TabId | null {
    const active = this.#active_ids[pane];
    return (
      this.mru_order.find(
        (id) =>
          id !== active &&
          this.#tabs.some((t) => t.id === id && t.pane === pane),
      ) ?? null
    );
  }

  private move_to_front_mru(tab_id: TabId) {
    const next = this.mru_order.filter((id) => id !== tab_id);
    this.mru_order = [tab_id, ...next];
  }

  private remove_conflicts(note_paths: NotePath[]) {
    const orphaned = note_paths.filter((path) => !this.find_tab_by_path(path));
    if (orphaned.length === 0) return;

    const keys_to_remove = new Set(orphaned.map(conflict_path_key));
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
      this.#tabs.find(
        (t) =>
          t.kind === "note" && paths_equal_ignore_case(t.note_path, note_path),
      ) ?? null
    );
  }

  find_tab_in_pane(pane: Pane, note_path: NotePath): Tab | null {
    return (
      this.#tabs.find(
        (t) =>
          t.pane === pane &&
          t.kind === "note" &&
          paths_equal_ignore_case(t.note_path, note_path),
      ) ?? null
    );
  }

  private add_tab(tab: Tab): Tab {
    this.tabs = [...this.#tabs, tab];
    this.set_active(tab.pane, tab.id);
    this.active_pane = tab.pane;
    this.mru_order = [tab.id, ...this.mru_order];
    return tab;
  }

  private open_or_focus(spec: TabSpec): Tab {
    const existing = this.#tabs.find((t) => t.id === spec.id);
    if (existing) {
      this.activate_tab(existing.id);
      return existing;
    }
    return this.add_tab({
      ...spec,
      is_pinned: false,
      is_dirty: false,
      pane: "primary",
    } as Tab);
  }

  open_tab(note_path: NotePath, title: string, pane: Pane = "primary"): Tab {
    const existing = this.find_tab_in_pane(pane, note_path);
    if (existing) {
      this.activate_tab(existing.id);
      return existing;
    }
    return this.add_tab({
      kind: "note",
      id: pane_tab_id(pane, note_path),
      note_path,
      title,
      is_pinned: false,
      is_dirty: false,
      pane,
    });
  }

  open_document_tab(file_path: string, title: string, file_type: string): Tab {
    return this.open_or_focus({
      kind: "document",
      id: file_path,
      file_path,
      file_type,
      title,
    });
  }

  open_graph_tab(tab_id: string, title: string): Tab {
    return this.open_or_focus({
      kind: "graph",
      id: tab_id,
      view_mode: "vault",
      title,
    });
  }

  open_bases_tab(tab_id: string, title: string): Tab {
    return this.open_or_focus({ kind: "bases", id: tab_id, title });
  }

  open_search_graph_tab(tab_id: string, title: string, query: string): Tab {
    return this.open_or_focus({
      kind: "search_graph",
      id: tab_id,
      query,
      title,
    });
  }

  open_assistant_session_tab(
    tab_id: string,
    title: string,
    session_id: string,
  ): Tab {
    return this.open_or_focus({
      kind: "assistant_session",
      id: tab_id,
      session_id,
      title,
    });
  }

  open_assistant_proposals_tab(tab_id: string, title: string): Tab {
    return this.open_or_focus({
      kind: "assistant_proposals",
      id: tab_id,
      title,
    });
  }

  open_settings_tab(tab_id: string, title: string): Tab {
    return this.open_or_focus({ kind: "settings", id: tab_id, title });
  }

  activate_tab(tab_id: TabId) {
    const tab = this.#tabs.find((t) => t.id === tab_id);
    if (!tab) return;
    this.set_active(tab.pane, tab_id);
    this.active_pane = tab.pane;
    this.move_to_front_mru(tab_id);
  }

  private successor_in(pane: Pane, removed_index: number): TabId | null {
    const pane_tabs = this.pane_tabs(pane);
    const mru_next = this.mru_order.find((id) =>
      pane_tabs.some((t) => t.id === id),
    );
    if (mru_next) return mru_next;
    return pane_tabs[Math.min(removed_index, pane_tabs.length - 1)]?.id ?? null;
  }

  private drop_tab_state(ids: Set<TabId>) {
    this.editor_snapshots = new Map(
      [...this.editor_snapshots].filter(([id]) => !ids.has(id)),
    );
    this.note_cache = new Map(
      [...this.note_cache].filter(([id]) => !ids.has(id)),
    );
    this.mru_order = this.mru_order.filter((id) => !ids.has(id));
  }

  private rekey(renames: Map<TabId, TabId>) {
    if (renames.size === 0) return;
    this.editor_snapshots = rekey_map(this.editor_snapshots, renames);
    this.note_cache = rekey_map(this.note_cache, renames);
    this.mru_order = this.mru_order.map((id) => renames.get(id) ?? id);
    for (const pane of ["primary", "secondary"] as const) {
      const active = this.#active_ids[pane];
      const renamed = active ? renames.get(active) : undefined;
      if (renamed) this.set_active(pane, renamed);
    }
  }

  // Invariant: the secondary pane has tabs only while the primary pane does,
  // and a pane with tabs has an active tab.
  private settle_panes() {
    if (this.pane_tabs("primary").length === 0 && this.is_split) {
      this.promote_secondary();
    }
    for (const pane of ["primary", "secondary"] as const) {
      const pane_tabs = this.pane_tabs(pane);
      const active = this.#active_ids[pane];
      if (pane_tabs.length === 0) {
        if (active !== null) this.set_active(pane, null);
      } else if (!pane_tabs.some((t) => t.id === active)) {
        this.set_active(pane, this.successor_in(pane, 0));
      }
    }
    if (!this.is_split) this.active_pane = "primary";
  }

  private promote_secondary() {
    const renames = new Map<TabId, TabId>();
    const secondary_active = this.#active_ids.secondary;
    this.tabs = this.#tabs.map((t) => {
      if (t.pane !== "secondary" || !can_open_in_secondary(t)) return t;
      const id = pane_tab_id("primary", t.note_path);
      renames.set(t.id, id);
      return { ...t, id, pane: "primary" as Pane };
    });
    this.#active_ids.secondary = null;
    this.rekey(renames);
    this.set_active(
      "primary",
      secondary_active ? (renames.get(secondary_active) ?? null) : null,
    );
    this.active_pane = "primary";
  }

  close_tab(tab_id: TabId): TabId | null {
    const closing = this.#tabs.find((t) => t.id === tab_id);
    if (!closing) return this.active_tab_id;
    const pane_index = this.pane_tabs(closing.pane).indexOf(closing);

    this.drop_tab_state(new Set([tab_id]));
    this.tabs = this.#tabs.filter((t) => t.id !== tab_id);
    if (can_open_in_secondary(closing))
      this.remove_conflicts([closing.note_path]);

    if (this.#active_ids[closing.pane] === tab_id) {
      this.set_active(
        closing.pane,
        this.successor_in(closing.pane, pane_index),
      );
    }
    this.settle_panes();
    return this.active_tab_id;
  }

  private close_tabs(removed: Tab[]) {
    const removed_ids = new Set(removed.map((t) => t.id));
    this.drop_tab_state(removed_ids);
    this.tabs = this.#tabs.filter((t) => !removed_ids.has(t.id));
    this.remove_conflicts(
      removed.filter(can_open_in_secondary).map((t) => t.note_path),
    );
  }

  close_other_tabs(keep_tab_id: TabId) {
    const keep = this.#tabs.find((t) => t.id === keep_tab_id);
    if (!keep) return;
    this.close_tabs(
      this.pane_tabs(keep.pane).filter(
        (t) => t.id !== keep_tab_id && !t.is_pinned,
      ),
    );
    this.set_active(keep.pane, keep_tab_id);
    this.settle_panes();
  }

  close_tabs_to_right(tab_id: TabId) {
    const anchor = this.#tabs.find((t) => t.id === tab_id);
    if (!anchor) return;
    const pane_tabs = this.pane_tabs(anchor.pane);
    const index = pane_tabs.indexOf(anchor);
    const removed = pane_tabs.filter((t, i) => i > index && !t.is_pinned);
    const active = this.#active_ids[anchor.pane];
    this.close_tabs(removed);
    if (removed.some((t) => t.id === active)) {
      this.set_active(anchor.pane, tab_id);
    }
    this.settle_panes();
  }

  close_all_tabs() {
    this.tabs = [];
    this.set_active("primary", null);
    this.set_active("secondary", null);
    this.active_pane = "primary";
    this.editor_snapshots = new Map();
    this.note_cache = new Map();
    this.conflicted_note_paths = new Map();
    this.mru_order = [];
  }

  set_search_graph_query(tab_id: TabId, query: string, title: string) {
    const tab = this.#tabs.find((t) => t.id === tab_id);
    if (tab?.kind !== "search_graph") return;
    if (tab.query === query && tab.title === title) return;
    this.tabs = this.#tabs.map((t) =>
      t.id === tab_id ? { ...t, query, title } : t,
    );
  }

  set_dirty(tab_id: TabId, is_dirty: boolean) {
    const tab = this.#tabs.find((t) => t.id === tab_id);
    if (!tab) return;
    if (tab.is_dirty === is_dirty) return;
    if (!is_dirty && tab.kind === "note") {
      this.clear_conflict(tab.note_path);
    }
    this.tabs = this.#tabs.map((t) =>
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
    const tab_ids = this.#tabs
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

  private set_pane_tabs(pane: Pane, pane_tabs: Tab[]) {
    this.tabs = [...this.#tabs.filter((t) => t.pane !== pane), ...pane_tabs];
  }

  private set_pinned(tab_id: TabId, is_pinned: boolean) {
    const tab = this.#tabs.find((t) => t.id === tab_id);
    if (!tab || tab.is_pinned === is_pinned) return;
    const others = this.pane_tabs(tab.pane).filter((t) => t.id !== tab_id);
    const pinned = others.filter((t) => t.is_pinned);
    const unpinned = others.filter((t) => !t.is_pinned);
    this.set_pane_tabs(tab.pane, [
      ...pinned,
      { ...tab, is_pinned },
      ...unpinned,
    ]);
  }

  pin_tab(tab_id: TabId) {
    this.set_pinned(tab_id, true);
  }

  unpin_tab(tab_id: TabId) {
    this.set_pinned(tab_id, false);
  }

  private rename_note_tabs(rename_path: (path: NotePath) => NotePath | null) {
    const renames = new Map<TabId, TabId>();
    const new_paths = new Map<TabId, NotePath>();
    const conflict_renames: [NotePath, NotePath][] = [];
    this.tabs = this.#tabs.map((t) => {
      if (!can_open_in_secondary(t)) return t;
      const new_path = rename_path(t.note_path);
      if (new_path === null) return t;
      const id = pane_tab_id(t.pane, new_path);
      renames.set(t.id, id);
      new_paths.set(id, new_path);
      if (this.has_conflict(t.note_path)) {
        conflict_renames.push([t.note_path, new_path]);
      }
      return {
        ...t,
        id,
        note_path: new_path,
        title: note_name_from_path(new_path),
      };
    });
    this.rekey(renames);
    if (new_paths.size > 0) {
      this.note_cache = new Map(
        [...this.note_cache].map(([id, note]) => {
          const path = new_paths.get(id);
          if (!path) return [id, note];
          const name = note_name_from_path(path);
          return [
            id,
            {
              ...note,
              meta: { ...note.meta, id: path, path, name, title: name },
            },
          ];
        }),
      );
    }
    for (const [old_path, new_path] of conflict_renames) {
      this.clear_conflict(old_path);
      this.mark_conflict(new_path);
    }
  }

  private rename_document_tabs(
    rename_path: (path: string) => string | null,
    file_type?: string,
  ): boolean {
    const renames = new Map<TabId, TabId>();
    this.tabs = this.#tabs.map((tab) => {
      if (tab.kind !== "document") return tab;
      const new_path = rename_path(tab.file_path);
      if (new_path === null) return tab;
      renames.set(tab.id, new_path);
      return {
        ...tab,
        id: new_path,
        file_path: new_path,
        title: note_name_from_path(new_path),
        file_type: file_type ?? tab.file_type,
      };
    });
    this.rekey(renames);
    return renames.size > 0;
  }

  update_tab_path(
    old_path: NotePath,
    new_path: NotePath,
    file_type?: string,
    is_stored: IsStoredPath = () => false,
  ) {
    const is_document = this.rename_document_tabs(
      (path) => (path === old_path ? new_path : null),
      file_type,
    );
    if (is_document) return;
    this.rename_note_tabs((path) =>
      path.length === old_path.length &&
      is_moved_with(path, old_path, is_stored)
        ? new_path
        : null,
    );
  }

  update_tab_path_prefix(
    old_prefix: string,
    new_prefix: string,
    is_stored: IsStoredPath = () => false,
  ) {
    const old_folder = old_prefix.slice(0, -1);
    const rename_path = (path: string) =>
      is_moved_with(path, old_folder, is_stored)
        ? `${new_prefix}${path.slice(old_prefix.length)}`
        : null;
    this.rename_document_tabs(rename_path);
    this.rename_note_tabs((path) => rename_path(path) as NotePath | null);
  }

  remove_tab_by_path(note_path: NotePath): TabId | null {
    const matching = this.#tabs.filter(
      (t) =>
        t.kind === "note" && paths_equal_ignore_case(t.note_path, note_path),
    );
    for (const tab of matching) this.close_tab(tab.id);
    return this.active_tab_id;
  }

  dirty_tabs_under_path(path: string): Tab[] {
    return this.#tabs.filter(
      (tab) => tab.is_dirty && is_tab_under_path(tab, path),
    );
  }

  close_tabs_under_path(path: string): ClosedTabsSnapshot | null {
    const closing = this.#tabs.filter((tab) => is_tab_under_path(tab, path));
    if (closing.length === 0) return null;

    const before = {
      tabs: this.#tabs,
      active_tab_id: this.active_tab_id,
      secondary_active_tab_id: this.secondary_active_tab_id,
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
      remaining_tab_ids: this.#tabs.map((tab) => tab.id),
      remaining_active_tab_id: this.active_tab_id,
    };
  }

  // Restores only onto the exact tab set the close left behind: once the user
  // has opened, closed or switched tabs, reopening would override their choice.
  restore_closed_tabs(snapshot: ClosedTabsSnapshot): boolean {
    const is_unchanged =
      this.active_tab_id === snapshot.remaining_active_tab_id &&
      this.#tabs.length === snapshot.remaining_tab_ids.length &&
      this.#tabs.every((tab, i) => tab.id === snapshot.remaining_tab_ids[i]);
    if (!is_unchanged) return false;

    const current = new Map(this.#tabs.map((tab) => [tab.id, tab]));
    this.tabs = snapshot.tabs.map(
      (tab) => current.get(tab.id) ?? { ...tab, is_dirty: false },
    );
    this.active_tab_id = snapshot.active_tab_id;
    this.#active_ids.secondary = snapshot.secondary_active_tab_id;
    this.active_pane = snapshot.active_pane;
    this.mru_order = snapshot.mru_order;
    return true;
  }

  reorder_tab(from_id: TabId, to_id: TabId) {
    if (from_id === to_id) return;
    const from_tab = this.#tabs.find((t) => t.id === from_id);
    const to_tab = this.#tabs.find((t) => t.id === to_id);
    if (!from_tab || !to_tab) return;
    if (from_tab.pane !== to_tab.pane) return;
    if (from_tab.is_pinned !== to_tab.is_pinned) return;

    const pane_tabs = this.pane_tabs(from_tab.pane);
    const to_index = pane_tabs.indexOf(to_tab);
    const next = pane_tabs.filter((t) => t.id !== from_id);
    next.splice(to_index, 0, from_tab);
    this.set_pane_tabs(from_tab.pane, next);
  }

  private move_tab_by(tab_id: TabId, offset: -1 | 1) {
    const tab = this.#tabs.find((t) => t.id === tab_id);
    if (!tab) return;
    const pane_tabs = this.pane_tabs(tab.pane);
    const neighbour = pane_tabs[pane_tabs.indexOf(tab) + offset];
    if (neighbour) this.reorder_tab(tab_id, neighbour.id);
  }

  move_tab_left(tab_id: TabId) {
    this.move_tab_by(tab_id, -1);
  }

  move_tab_right(tab_id: TabId) {
    this.move_tab_by(tab_id, 1);
  }

  // Moves a note tab to the other pane. When that pane already shows the note
  // the moving tab closes and the existing one is focused instead.
  move_tab_to_pane(
    tab_id: TabId,
    pane: Pane,
    before_id: TabId | null = null,
  ): Tab | null {
    const tab = this.#tabs.find((t) => t.id === tab_id);
    if (!tab || tab.pane === pane || !can_open_in_secondary(tab)) return null;

    const existing = this.find_tab_in_pane(pane, tab.note_path);
    if (existing) {
      if (tab.is_dirty) this.set_dirty(existing.id, true);
      this.adopt_cached_note(tab.id, existing.id);
      this.activate_tab(existing.id);
      this.close_tab(tab.id);
      return this.find_tab_by_path(tab.note_path);
    }

    const moved: Tab = { ...tab, id: pane_tab_id(pane, tab.note_path), pane };
    const source_index = this.pane_tabs(tab.pane).indexOf(tab);
    const was_active = this.#active_ids[tab.pane] === tab.id;
    const without = this.#tabs.filter((t) => t.id !== tab.id);
    this.tabs = [
      ...without.filter((t) => t.pane !== pane),
      ...insert_in_group(
        without.filter((t) => t.pane === pane),
        moved,
        before_id,
      ),
    ];
    if (was_active) {
      this.set_active(tab.pane, this.successor_in(tab.pane, source_index));
    }
    this.rekey(new Map([[tab.id, moved.id]]));
    this.activate_tab(moved.id);
    this.settle_panes();
    return this.find_tab_in_pane(
      this.is_split ? pane : "primary",
      tab.note_path,
    );
  }

  private adopt_cached_note(from_id: TabId, to_id: TabId) {
    const cached = this.note_cache.get(from_id);
    if (cached && !this.note_cache.has(to_id)) {
      this.set_cached_note(to_id, cached);
    }
  }

  // Joins the split: secondary tabs move to the primary pane, and a note
  // already open there keeps one tab carrying the secondary copy's state.
  join_panes() {
    const renames = new Map<TabId, TabId>();
    const duplicates: Tab[] = [];
    for (const tab of this.pane_tabs("secondary")) {
      if (!can_open_in_secondary(tab)) continue;
      const existing = this.find_tab_in_pane("primary", tab.note_path);
      if (!existing) {
        renames.set(tab.id, pane_tab_id("primary", tab.note_path));
        continue;
      }
      if (tab.is_dirty) this.set_dirty(existing.id, true);
      this.adopt_cached_note(tab.id, existing.id);
      duplicates.push(tab);
    }
    this.close_tabs(duplicates);
    this.tabs = this.#tabs.map((t) => {
      const id = renames.get(t.id);
      return id ? { ...t, id, pane: "primary" as Pane } : t;
    });
    this.#active_ids.secondary = null;
    this.rekey(renames);
    this.settle_panes();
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
    const active_ids = new Set([
      this.#active_ids.primary,
      this.#active_ids.secondary,
    ]);
    return (
      this.#tabs.find(
        (t) => !t.is_pinned && !t.is_dirty && !active_ids.has(t.id),
      ) ?? null
    );
  }

  get_dirty_tabs(): Tab[] {
    return this.#tabs.filter((t) => t.is_dirty);
  }

  set_active_pane(pane: Pane) {
    if (pane === "secondary" && !this.is_split) return;
    this.active_pane = pane;
  }

  toggle_split_direction() {
    this.split_direction =
      this.split_direction === "horizontal" ? "vertical" : "horizontal";
  }

  restore_tabs(
    tabs: Tab[],
    active_tab_id: TabId | null,
    secondary_active_tab_id: TabId | null = null,
  ) {
    const seen = new Set<TabId>();
    this.tabs = tabs
      .map((t) =>
        t.pane === "secondary" && !can_open_in_secondary(t)
          ? { ...t, pane: "primary" as Pane }
          : t,
      )
      .filter((t) => !seen.has(t.id) && seen.add(t.id));
    this.conflicted_note_paths = new Map();
    this.#active_ids = { primary: null, secondary: null };
    this.set_active(
      "secondary",
      this.resolve_restored_active("secondary", secondary_active_tab_id),
    );
    this.set_active(
      "primary",
      this.resolve_restored_active("primary", active_tab_id),
    );
    const active_ids = [this.#active_ids.primary, this.#active_ids.secondary];
    this.mru_order = [
      ...active_ids.filter((id): id is TabId => id !== null),
      ...this.#tabs.map((t) => t.id).filter((id) => !active_ids.includes(id)),
    ];
    this.settle_panes();
  }

  private resolve_restored_active(pane: Pane, id: TabId | null): TabId | null {
    const pane_tabs = this.pane_tabs(pane);
    if (pane_tabs.some((t) => t.id === id)) return id;
    return pane_tabs[0]?.id ?? null;
  }

  reset() {
    this.tabs = [];
    this.#active_ids = { primary: null, secondary: null };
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
