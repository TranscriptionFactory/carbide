import type { NoteId, NotePath } from "$lib/shared/types/ids";
import { is_linked_note_path, type NoteMeta } from "$lib/shared/types/note";
import type {
  FileMeta,
  FolderContents,
  FolderStats,
} from "$lib/shared/types/filetree";
import {
  is_path_same_or_descendant,
  note_name_from_path,
  paths_equal_ignore_case,
  rebase_path,
} from "$lib/shared/utils/path";
import type { TrashListEntry } from "$lib/features/note/types/trash";
import type { ClosedTabsSnapshot } from "$lib/features/tab";

function normalized_note_path(path: NotePath): NotePath {
  if (path.endsWith(".md")) return path;
  return `${path}.md` as NotePath;
}

const RECENT_NOTES_LIMIT = 10;
const ACCESS_WINDOW_MS = 24 * 60 * 60 * 1000;
const ACCESS_PER_NOTE_LIMIT = 16;

function normalize_starred_paths(paths: string[]): string[] {
  const seen_lower = new Set<string>();
  const normalized: string[] = [];
  for (const raw_path of paths) {
    const path = raw_path.trim();
    const lower_path = path.toLowerCase();
    if (!path || seen_lower.has(lower_path)) continue;
    seen_lower.add(lower_path);
    normalized.push(path);
  }
  return normalized;
}

function normalize_recent_notes(notes: NoteMeta[]): NoteMeta[] {
  const seen_lower = new Set<string>();
  const normalized: NoteMeta[] = [];
  for (const note of notes) {
    const lower_id = note.id.toLowerCase();
    if (seen_lower.has(lower_id)) continue;
    seen_lower.add(lower_id);
    normalized.push(note);
    if (normalized.length >= RECENT_NOTES_LIMIT) break;
  }
  return normalized;
}

const DELETED_ITEMS_LIMIT = 20;

export type RemovedSubtree = {
  notes: NoteMeta[];
  files: FileMeta[];
  folder_paths: string[];
  starred_paths: string[];
};

export type DeletedItem = {
  trash_id: string;
  path: string;
  label: string;
  removed: RemovedSubtree;
  closed_tabs: ClosedTabsSnapshot | null;
  proposal_ids?: string[];
  chat_ids?: string[];
  // Items that one command deleted. One Undo restores them together.
  batch_id?: string;
};

const batch_key = (item: DeletedItem) => item.batch_id ?? item.trash_id;

function merge_by_path<T extends { path: string }>(
  current: T[],
  restored: T[],
): T[] {
  const known = new Set(current.map((entry) => entry.path));
  return [
    ...current,
    ...restored.filter((entry) => !known.has(entry.path)),
  ].sort((a, b) => a.path.localeCompare(b.path));
}

export class NotesStore {
  notes = $state<NoteMeta[]>([]);
  deleted_items = $state.raw<DeletedItem[]>([]);
  trashed_entries = $state.raw<TrashListEntry[]>([]);
  folder_paths = $state<string[]>([]);
  files = $state<FileMeta[]>([]);
  recent_notes = $state<NoteMeta[]>([]);
  starred_paths = $state<string[]>([]);
  // The files that the index lists, also those in folders that are not loaded.
  indexed_paths = $state.raw<string[]>([]);
  note_access_history = $state<Map<string, number[]>>(new Map());
  dashboard_stats = $state<{
    status: "idle" | "loading" | "ready" | "error";
    value: FolderStats | null;
    error: string | null;
  }>({
    status: "idle",
    value: null,
    error: null,
  });

  set_notes(notes: NoteMeta[]) {
    this.notes = [...notes].sort((a, b) => a.path.localeCompare(b.path));
  }

  add_note(note: NoteMeta) {
    const existing = this.notes.find((entry) => entry.id === note.id);
    if (existing) return;
    this.notes = [...this.notes, note].sort((a, b) =>
      a.path.localeCompare(b.path),
    );
  }

  set_indexed_paths(paths: string[]) {
    this.indexed_paths = paths;
  }

  forget_indexed_path(path: string) {
    this.indexed_paths = this.indexed_paths.filter(
      (indexed) => !is_path_same_or_descendant(indexed, path),
    );
  }

  private rename_indexed_path(old_path: string, new_path: string) {
    this.indexed_paths = this.indexed_paths.map((path) =>
      rebase_path(path, old_path, new_path),
    );
  }

  remove_note(note_id: NoteId) {
    this.forget_indexed_path(note_id);
    this.notes = this.notes.filter((note) => note.id !== note_id);
    this.remove_starred_path(note_id);
  }

  rename_note(old_path: NotePath, new_path: NotePath) {
    const normalized_new = old_path.endsWith(".md")
      ? normalized_note_path(new_path)
      : new_path;
    const parts = normalized_new.split("/");
    const leaf = parts[parts.length - 1] ?? "";
    const name = leaf.slice(0, -3);

    this.notes = this.notes
      .map((note) => {
        if (note.path !== old_path) return note;
        const has_custom_title = note.title && note.title !== note.name;
        return {
          ...note,
          id: normalized_new,
          path: normalized_new,
          name,
          title: has_custom_title ? note.title : name,
        };
      })
      .sort((a, b) => a.path.localeCompare(b.path));

    this.rename_starred_path(old_path, normalized_new);
    this.rename_indexed_path(old_path, normalized_new);
  }

  update_note_blurb(note_id: NoteId, blurb: string) {
    this.notes = this.notes.map((note) =>
      note.id === note_id ? { ...note, blurb } : note,
    );
  }

  update_note_visuals(
    note_id: NoteId,
    color: string | undefined,
    icon: string | undefined,
  ) {
    this.notes = this.notes.map((note) =>
      note.id === note_id
        ? {
            ...note,
            ...(color !== undefined ? { color } : {}),
            ...(icon !== undefined ? { icon } : {}),
          }
        : note,
    );
  }

  update_note_after_save(
    note_id: NoteId,
    blurb: string,
    color: string | undefined,
    icon: string | undefined,
  ) {
    this.notes = this.notes.map((note) =>
      note.id === note_id ? { ...note, blurb, color, icon } : note,
    );
  }

  set_recent_notes(notes: NoteMeta[]) {
    this.recent_notes = normalize_recent_notes(notes);
  }

  add_recent_note(note: NoteMeta, now_ms?: number) {
    const filtered = this.recent_notes.filter(
      (item) => !paths_equal_ignore_case(item.id, note.id),
    );
    this.recent_notes = normalize_recent_notes([note, ...filtered]);
    this.record_note_access(note.id, now_ms ?? Date.now());
  }

  record_note_access(note_id: string, now_ms: number) {
    const cutoff = now_ms - ACCESS_WINDOW_MS;
    const next = new Map(this.note_access_history);
    const prior = next.get(note_id) ?? [];
    const fresh = [...prior.filter((ts) => ts >= cutoff), now_ms];
    if (fresh.length > ACCESS_PER_NOTE_LIMIT) {
      fresh.splice(0, fresh.length - ACCESS_PER_NOTE_LIMIT);
    }
    next.set(note_id, fresh);
    this.note_access_history = next;
  }

  remove_recent_note(note_id: NoteId) {
    this.recent_notes = this.recent_notes.filter((note) => note.id !== note_id);
    if (this.note_access_history.has(note_id)) {
      const next = new Map(this.note_access_history);
      next.delete(note_id);
      this.note_access_history = next;
    }
  }

  remove_recent_notes_by_prefix(prefix: string) {
    this.recent_notes = this.recent_notes.filter(
      (note) => !note.path.startsWith(prefix),
    );
  }

  rename_recent_note(old_id: NoteId, next_note: NoteMeta) {
    const index = this.recent_notes.findIndex((note) =>
      paths_equal_ignore_case(note.id, old_id),
    );
    if (index < 0) return;
    const filtered = this.recent_notes.filter(
      (note) =>
        !paths_equal_ignore_case(note.id, old_id) &&
        !paths_equal_ignore_case(note.id, next_note.id),
    );
    filtered.splice(index, 0, next_note);
    this.recent_notes = normalize_recent_notes(filtered);
  }

  repath_recent_note(old_path: NotePath, new_path: NotePath) {
    const next_note =
      this.notes.find((note) => note.path === new_path) ??
      this.recent_notes.find((note) => note.path === old_path);
    if (!next_note) return;
    this.rename_recent_note(old_path, {
      ...next_note,
      id: new_path,
      path: new_path,
      name: note_name_from_path(new_path),
    });
  }

  update_recent_note_path_prefix(old_prefix: string, new_prefix: string) {
    const updated = this.recent_notes.map((note) => {
      if (!note.path.startsWith(old_prefix)) {
        return note;
      }
      const next_path =
        `${new_prefix}${note.path.slice(old_prefix.length)}` as NotePath;
      return {
        ...note,
        id: next_path,
        path: next_path,
      };
    });
    this.recent_notes = normalize_recent_notes(updated);
  }

  set_folder_paths(folder_paths: string[]) {
    // The disk does not list the linked sources, and the tree shows them.
    const linked_paths = this.folder_paths.filter(is_linked_note_path);
    this.folder_paths = [...new Set([...folder_paths, ...linked_paths])].sort(
      (a, b) => a.localeCompare(b),
    );
  }

  get vault_folder_paths(): string[] {
    return this.folder_paths.filter((path) => !is_linked_note_path(path));
  }

  holds_path(path: string): boolean {
    return (
      this.folder_paths.includes(path) ||
      this.notes.some((note) => note.path === path) ||
      this.files.some((file) => file.path === path) ||
      this.indexed_paths.some((indexed) =>
        is_path_same_or_descendant(indexed, path),
      )
    );
  }

  set_starred_paths(paths: string[]) {
    this.starred_paths = normalize_starred_paths(paths);
  }

  toggle_star_path(path: string) {
    const normalized = path.trim();
    if (!normalized) return;
    const existing_index = this.starred_paths.findIndex((p) =>
      paths_equal_ignore_case(p, normalized),
    );
    if (existing_index >= 0) {
      this.starred_paths = this.starred_paths.filter(
        (_, i) => i !== existing_index,
      );
    } else {
      this.starred_paths = [...this.starred_paths, normalized];
    }
  }

  is_starred_path(path: string): boolean {
    return this.starred_paths.some((p) => paths_equal_ignore_case(p, path));
  }

  remove_starred_path(path: string) {
    this.starred_paths = this.starred_paths.filter((p) => p !== path);
  }

  remove_starred_paths_by_prefix(prefix_path: string) {
    const prefix = `${prefix_path}/`;
    this.starred_paths = this.starred_paths.filter(
      (path) => path !== prefix_path && !path.startsWith(prefix),
    );
  }

  rename_starred_path(old_path: string, new_path: string) {
    this.starred_paths = normalize_starred_paths(
      this.starred_paths.map((p) => (p === old_path ? new_path : p)),
    );
  }

  rename_starred_paths_by_prefix(
    old_prefix_path: string,
    new_prefix_path: string,
  ) {
    const old_prefix = `${old_prefix_path}/`;
    const new_prefix = `${new_prefix_path}/`;
    this.starred_paths = normalize_starred_paths(
      this.starred_paths.map((path) => {
        if (path === old_prefix_path) return new_prefix_path;
        if (!path.startsWith(old_prefix)) return path;
        return `${new_prefix}${path.slice(old_prefix.length)}`;
      }),
    );
  }

  add_folder_path(path: string) {
    if (this.folder_paths.includes(path)) return;
    this.folder_paths = [...this.folder_paths, path].sort((a, b) =>
      a.localeCompare(b),
    );
  }

  remove_folder(path: string) {
    const prefix = `${path}/`;
    this.notes = this.notes.filter((note) => !note.path.startsWith(prefix));
    this.files = this.files.filter((file) => !file.path.startsWith(prefix));
    this.folder_paths = this.folder_paths.filter(
      (folder_path) => folder_path !== path && !folder_path.startsWith(prefix),
    );
    this.remove_starred_paths_by_prefix(path);
    this.forget_indexed_path(path);
  }

  capture_subtree(path: string): RemovedSubtree {
    return {
      notes: this.notes.filter((note) =>
        is_path_same_or_descendant(note.path, path),
      ),
      files: this.files.filter((file) =>
        is_path_same_or_descendant(file.path, path),
      ),
      folder_paths: this.folder_paths.filter((folder_path) =>
        is_path_same_or_descendant(folder_path, path),
      ),
      starred_paths: this.starred_paths.filter((starred_path) =>
        is_path_same_or_descendant(starred_path, path),
      ),
    };
  }

  restore_subtree(removed: RemovedSubtree) {
    this.notes = merge_by_path(this.notes, removed.notes);
    this.files = merge_by_path(this.files, removed.files);
    this.folder_paths = [
      ...new Set([...this.folder_paths, ...removed.folder_paths]),
    ].sort((a, b) => a.localeCompare(b));
    this.set_starred_paths([...this.starred_paths, ...removed.starred_paths]);
  }

  push_deleted_item(item: DeletedItem) {
    const items = [...this.deleted_items, item];
    const kept_batches = new Set(
      [...new Set(items.map(batch_key))].slice(-DELETED_ITEMS_LIMIT),
    );
    this.deleted_items = items.filter((entry) =>
      kept_batches.has(batch_key(entry)),
    );
  }

  take_deleted_batch(trash_id?: string): DeletedItem[] {
    const item = trash_id
      ? this.deleted_items.find((entry) => entry.trash_id === trash_id)
      : this.deleted_items.at(-1);
    if (!item) return [];
    const is_in_batch = (entry: DeletedItem) =>
      batch_key(entry) === batch_key(item);
    const batch = this.deleted_items.filter(is_in_batch);
    this.deleted_items = this.deleted_items.filter(
      (entry) => !is_in_batch(entry),
    );
    return batch;
  }

  take_deleted_item(trash_id: string): DeletedItem | null {
    const item = this.deleted_items.find(
      (entry) => entry.trash_id === trash_id,
    );
    if (!item) return null;
    this.deleted_items = this.deleted_items.filter((entry) => entry !== item);
    return item;
  }

  set_trashed_entries(entries: TrashListEntry[]) {
    this.trashed_entries = entries;
  }

  rename_folder(old_path: string, new_path: string) {
    const old_prefix = `${old_path}/`;
    const new_prefix = `${new_path}/`;

    this.notes = this.notes.map((note) => {
      if (!note.path.startsWith(old_prefix)) return note;
      const updated_path =
        `${new_prefix}${note.path.slice(old_prefix.length)}` as NotePath;
      return {
        ...note,
        id: updated_path,
        path: updated_path,
      };
    });

    this.files = this.files.map((file) => {
      if (!file.path.startsWith(old_prefix)) return file;
      const updated_path = `${new_prefix}${file.path.slice(old_prefix.length)}`;
      return {
        ...file,
        path: updated_path,
      };
    });

    this.folder_paths = this.folder_paths.map((folder_path) => {
      if (folder_path === old_path) return new_path;
      if (folder_path.startsWith(old_prefix)) {
        return `${new_prefix}${folder_path.slice(old_prefix.length)}`;
      }
      return folder_path;
    });

    this.rename_starred_paths_by_prefix(old_path, new_path);
    this.rename_indexed_path(old_path, new_path);
  }

  merge_folder_contents(folder_path: string, contents: FolderContents) {
    const prefix = folder_path ? `${folder_path}/` : "";
    const incoming_files = contents.files ?? [];

    const fresh_child_names = new Set<string>();
    for (const subfolder of contents.subfolders) {
      const name = subfolder.slice(prefix.length).split("/")[0] ?? "";
      fresh_child_names.add(name);
    }
    for (const note of contents.notes) {
      const name = note.path.slice(prefix.length).split("/")[0] ?? "";
      fresh_child_names.add(name);
    }
    for (const file of incoming_files) {
      const name = file.path.slice(prefix.length).split("/")[0] ?? "";
      fresh_child_names.add(name);
    }

    const is_stale = (path: string): boolean => {
      if (folder_path !== "" && !path.startsWith(prefix)) return false;
      const top = path.slice(prefix.length).split("/")[0] ?? "";
      return !fresh_child_names.has(top);
    };

    const note_map = new Map(
      this.notes.filter((note) => !is_stale(note.path)).map((n) => [n.id, n]),
    );
    for (const note of contents.notes) {
      note_map.set(note.id, note);
    }
    for (const note of contents.folder_notes ?? []) {
      note_map.set(note.id, note);
    }
    this.notes = [...note_map.values()].sort((a, b) =>
      a.path.localeCompare(b.path),
    );

    const file_map = new Map(
      this.files.filter((file) => !is_stale(file.path)).map((f) => [f.path, f]),
    );
    for (const file of incoming_files) {
      file_map.set(file.path, file);
    }
    this.files = [...file_map.values()].sort((a, b) =>
      a.path.localeCompare(b.path),
    );

    const folder_set = new Set(
      this.folder_paths.filter((path) => !is_stale(path)),
    );
    for (const subfolder of contents.subfolders) {
      folder_set.add(subfolder);
    }
    if (folder_path) {
      folder_set.add(folder_path);
    }
    this.folder_paths = [...folder_set].sort((a, b) => a.localeCompare(b));
  }

  append_folder_page(_folder_path: string, contents: FolderContents) {
    const retained_notes = [...this.notes];
    const note_ids = new Set(retained_notes.map((note) => note.id));
    for (const note of [...contents.notes, ...(contents.folder_notes ?? [])]) {
      if (note_ids.has(note.id)) {
        continue;
      }
      retained_notes.push(note);
      note_ids.add(note.id);
    }
    this.notes = retained_notes;

    const incoming_files = contents.files ?? [];
    const retained_files = [...this.files];
    const file_paths = new Set(retained_files.map((file) => file.path));
    for (const file of incoming_files) {
      if (file_paths.has(file.path)) {
        continue;
      }
      retained_files.push(file);
      file_paths.add(file.path);
    }
    this.files = retained_files;

    const retained_folders = [...this.folder_paths];
    const folder_set = new Set(retained_folders);
    for (const folder_path of contents.subfolders) {
      if (folder_set.has(folder_path)) {
        continue;
      }
      retained_folders.push(folder_path);
      folder_set.add(folder_path);
    }
    this.folder_paths = retained_folders;
  }

  retain_entries(is_retained: (path: string) => boolean) {
    this.notes = this.notes.filter((note) => is_retained(note.path));
    this.folder_paths = this.folder_paths.filter(is_retained);
    this.files = this.files.filter((file) => is_retained(file.path));
  }

  set_dashboard_stats_loading() {
    this.dashboard_stats = {
      status: "loading",
      value: null,
      error: null,
    };
  }

  set_dashboard_stats(stats: FolderStats) {
    this.dashboard_stats = {
      status: "ready",
      value: stats,
      error: null,
    };
  }

  set_dashboard_stats_error(message: string) {
    this.dashboard_stats = {
      status: "error",
      value: null,
      error: message,
    };
  }

  clear_dashboard_stats() {
    this.dashboard_stats = {
      status: "idle",
      value: null,
      error: null,
    };
  }

  reset() {
    this.notes = [];
    this.folder_paths = [];
    this.files = [];
    this.recent_notes = [];
    this.starred_paths = [];
    this.indexed_paths = [];
    this.note_access_history = new Map();
    this.deleted_items = [];
    this.trashed_entries = [];
    this.clear_dashboard_stats();
  }
}
