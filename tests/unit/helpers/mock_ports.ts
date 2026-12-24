import type { VaultPort } from "$lib/features/vault/ports";
import type { NotesPort, FolderStats } from "$lib/features/note/ports";
import type {
  SearchPort,
  WorkspaceIndexPort,
} from "$lib/features/search/ports";
import type { FileCache } from "$lib/features/metadata";
import type {
  VaultId,
  VaultPath,
  NotePath,
  NoteId,
  MarkdownText,
} from "$lib/shared/types/ids";
import type { WatcherPort } from "$lib/features/watcher";
import type { VaultFsEvent } from "$lib/features/watcher";
import type { Vault } from "$lib/shared/types/vault";
import type { NoteMeta } from "$lib/shared/types/note";
import { is_path_same_or_descendant } from "$lib/shared/utils/path";
import { as_note_path } from "$lib/shared/types/ids";
import type {
  FolderContents,
  MoveConflictPolicy,
  MoveItem,
  MoveItemResult,
} from "$lib/shared/types/filetree";

export function create_mock_vault_port(): VaultPort & {
  _calls: {
    choose_vault: number;
    open_vault: VaultPath[];
    open_vault_by_id: VaultId[];
  };
  _mock_vaults: Vault[];
} {
  const mock = {
    _calls: {
      choose_vault: 0,
      open_vault: [] as VaultPath[],
      open_vault_by_id: [] as VaultId[],
    },
    _mock_vaults: [] as Vault[],
    choose_vault() {
      mock._calls.choose_vault++;
      return Promise.resolve(null);
    },
    open_vault(vault_path: VaultPath) {
      mock._calls.open_vault.push(vault_path);
      const vault = mock._mock_vaults.find((v) => v.path === vault_path);
      if (!vault)
        return Promise.reject(new Error(`Vault not found: ${vault_path}`));
      return Promise.resolve(vault);
    },
    open_vault_by_id(vault_id: VaultId) {
      mock._calls.open_vault_by_id.push(vault_id);
      const vault = mock._mock_vaults.find((v) => v.id === vault_id);
      if (!vault)
        return Promise.reject(new Error(`Vault not found: ${vault_id}`));
      return Promise.resolve(vault);
    },
    list_vaults() {
      return Promise.resolve(mock._mock_vaults);
    },
    remove_vault(vault_id: VaultId) {
      mock._mock_vaults = mock._mock_vaults.filter((v) => v.id !== vault_id);
      return Promise.resolve();
    },
    remember_last_vault(_vault_id: VaultId) {
      return Promise.resolve();
    },
    get_last_vault_id() {
      return Promise.resolve(null);
    },
    approve_vault_links() {
      return Promise.resolve();
    },
    resolve_file_to_vault() {
      return Promise.resolve(null);
    },
    open_folder(vault_path: VaultPath) {
      mock._calls.open_vault.push(vault_path);
      const vault = mock._mock_vaults.find((v) => v.path === vault_path);
      const resolved = vault ?? mock._mock_vaults[0];
      if (!resolved) return Promise.reject(new Error("no mock vault"));
      return Promise.resolve(resolved);
    },
    is_vault_folder(_vault_path: VaultPath) {
      return Promise.resolve(true);
    },
    promote_to_vault(vault_id: VaultId) {
      const vault = mock._mock_vaults.find((v) => v.id === vault_id);
      if (!vault) return Promise.reject(new Error("vault not found"));
      return Promise.resolve({ ...vault, mode: "vault" as const });
    },
    refresh_note_count(_vault_id: VaultId): Promise<null> {
      return Promise.resolve(null);
    },
  };
  return mock;
}

type MockTrashEntry = {
  vault_id: VaultId;
  path: string;
  is_dir: boolean;
  notes: NoteMeta[];
  folders: string[];
  is_copy?: boolean;
  deleted_at_ms?: number;
};

function free_restore_path(
  entry: MockTrashEntry,
  is_occupied: (path: string) => boolean,
): string {
  const slash = entry.path.lastIndexOf("/");
  const parent = entry.path.slice(0, slash + 1);
  const name = entry.path.slice(slash + 1);
  const dot = entry.is_dir ? -1 : name.lastIndexOf(".");
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot) : "";
  let candidate = entry.path;
  for (let n = 2; is_occupied(candidate); n++) {
    candidate = `${parent}${stem}-${String(n)}${ext}`;
  }
  return candidate;
}

export function create_mock_notes_port(): NotesPort & {
  _mock_notes: Map<VaultId, NoteMeta[]>;
  _mock_folders: Map<VaultId, string[]>;
  _mock_trash: Map<string, MockTrashEntry>;
  _calls: {
    delete_note: { vault_id: VaultId; note_id: NoteId }[];
    rename_note: { vault_id: VaultId; from: NotePath; to: NotePath }[];
    write_note: {
      vault_id: VaultId;
      note_id: NoteId;
      markdown: MarkdownText;
      expected_mtime_ms?: number;
    }[];
    create_note: {
      vault_id: VaultId;
      note_path: NotePath;
      markdown: MarkdownText;
    }[];
    create_folder: {
      vault_id: VaultId;
      parent_path: string;
      folder_name: string;
    }[];
    rename_folder: { vault_id: VaultId; from_path: string; to_path: string }[];
    delete_folder: { vault_id: VaultId; folder_path: string }[];
    restore_trashed_entry: { vault_id: VaultId; trash_id: string }[];
    purge_expired_trash: VaultId[];
    delete_trashed_entries: { vault_id: VaultId; trash_ids: string[] }[];
    get_folder_stats: { vault_id: VaultId; folder_path: string }[];
    move_items: {
      vault_id: VaultId;
      items: MoveItem[];
      target_folder: string;
      on_conflict: MoveConflictPolicy;
    }[];
  };
} {
  function add_trash_entry(entry: MockTrashEntry) {
    const trash_id = `trash-${String(mock._mock_trash.size + 1)}-${entry.path}`;
    mock._mock_trash.set(trash_id, entry);
    return { trash_id };
  }

  const mock = {
    pick_save_file_path: () => Promise.resolve(null),
    confirm_file_overwrite: () => Promise.resolve(false),
    copy_file: () => Promise.resolve(),
    _mock_notes: new Map<VaultId, NoteMeta[]>(),
    _mock_folders: new Map<VaultId, string[]>(),
    _mock_trash: new Map<string, MockTrashEntry>(),
    _calls: {
      delete_note: [] as { vault_id: VaultId; note_id: NoteId }[],
      rename_note: [] as { vault_id: VaultId; from: NotePath; to: NotePath }[],
      write_note: [] as {
        vault_id: VaultId;
        note_id: NoteId;
        markdown: MarkdownText;
        expected_mtime_ms?: number;
      }[],
      create_note: [] as {
        vault_id: VaultId;
        note_path: NotePath;
        markdown: MarkdownText;
      }[],
      create_folder: [] as {
        vault_id: VaultId;
        parent_path: string;
        folder_name: string;
      }[],
      rename_folder: [] as {
        vault_id: VaultId;
        from_path: string;
        to_path: string;
      }[],
      delete_folder: [] as { vault_id: VaultId; folder_path: string }[],
      restore_trashed_entry: [] as { vault_id: VaultId; trash_id: string }[],
      purge_expired_trash: [] as VaultId[],
      delete_trashed_entries: [] as {
        vault_id: VaultId;
        trash_ids: string[];
      }[],
      get_folder_stats: [] as { vault_id: VaultId; folder_path: string }[],
      move_items: [] as {
        vault_id: VaultId;
        items: MoveItem[];
        target_folder: string;
        on_conflict: MoveConflictPolicy;
      }[],
    },
    list_notes(vault_id: VaultId) {
      return Promise.resolve(mock._mock_notes.get(vault_id) || []);
    },
    list_folders(vault_id: VaultId) {
      return Promise.resolve(mock._mock_folders.get(vault_id) || []);
    },
    read_note(_vault_id: VaultId, _note_id: NoteId) {
      return Promise.resolve({
        meta: {
          id: _note_id,
          path: _note_id,
          name: String(_note_id).split("/").at(-1)?.replace(/\.md$/, "") ?? "",
          title: "",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
        markdown: "" as MarkdownText,
      });
    },
    write_note(
      vault_id: VaultId,
      note_id: NoteId,
      markdown: MarkdownText,
      expected_mtime_ms?: number,
    ) {
      const entry: {
        vault_id: VaultId;
        note_id: NoteId;
        markdown: MarkdownText;
        expected_mtime_ms?: number;
      } = { vault_id, note_id, markdown };
      if (expected_mtime_ms !== undefined) {
        entry.expected_mtime_ms = expected_mtime_ms;
      }
      mock._calls.write_note.push(entry);
      return Promise.resolve(Date.now());
    },
    write_and_index_note(
      vault_id: VaultId,
      note_id: NoteId,
      markdown: MarkdownText,
      expected_mtime_ms?: number,
    ) {
      const entry: {
        vault_id: VaultId;
        note_id: NoteId;
        markdown: MarkdownText;
        expected_mtime_ms?: number;
      } = { vault_id, note_id, markdown };
      if (expected_mtime_ms !== undefined) {
        entry.expected_mtime_ms = expected_mtime_ms;
      }
      mock._calls.write_note.push(entry);
      return Promise.resolve({
        new_mtime: Date.now(),
        blurb: "",
      });
    },
    create_note(
      vault_id: VaultId,
      note_path: NotePath,
      markdown: MarkdownText,
    ) {
      mock._calls.create_note.push({ vault_id, note_path, markdown });
      const stem =
        String(note_path).split("/").at(-1)?.replace(/\.md$/, "") ?? "";
      const new_note = {
        id: note_path,
        path: note_path,
        name: stem,
        title: note_path.replace(".md", ""),
        blurb: "",
        mtime_ms: Date.now(),
        ctime_ms: 0,
        size_bytes: markdown.length,
        file_type: null,
      };
      const current = mock._mock_notes.get(vault_id) || [];
      mock._mock_notes.set(vault_id, [...current, new_note]);
      return Promise.resolve(new_note);
    },
    delete_note(vault_id: VaultId, note_id: NoteId) {
      mock._calls.delete_note.push({ vault_id, note_id });
      const current = mock._mock_notes.get(vault_id) || [];
      mock._mock_notes.set(
        vault_id,
        current.filter((note) => note.id !== note_id),
      );
      return Promise.resolve(
        add_trash_entry({
          vault_id,
          path: note_id,
          is_dir: false,
          notes: current.filter((note) => note.id === note_id),
          folders: [],
        }),
      );
    },
    restore_trashed_entry(vault_id: VaultId, trash_id: string) {
      mock._calls.restore_trashed_entry.push({ vault_id, trash_id });
      const entry = mock._mock_trash.get(trash_id);
      if (!entry || entry.vault_id !== vault_id) {
        return Promise.reject(
          new Error(`cannot restore trash entry ${trash_id}: not found`),
        );
      }
      const notes = mock._mock_notes.get(vault_id) || [];
      const folders = mock._mock_folders.get(vault_id) || [];
      const is_occupied = (path: string) =>
        notes.some((note) => note.path === path) || folders.includes(path);
      const path = free_restore_path(entry, is_occupied);
      const move = (from: string) => `${path}${from.slice(entry.path.length)}`;
      const restored_notes = entry.notes.map((note) => ({
        ...note,
        id: as_note_path(move(note.path)),
        path: as_note_path(move(note.path)),
      }));
      mock._mock_trash.delete(trash_id);
      mock._mock_notes.set(vault_id, [...notes, ...restored_notes]);
      mock._mock_folders.set(vault_id, [
        ...folders,
        ...entry.folders.map(move),
      ]);
      return Promise.resolve({
        path,
        is_dir: entry.is_dir,
        note_paths: restored_notes.map((note) => note.path).sort(),
      });
    },
    list_trash(vault_id: VaultId) {
      return Promise.resolve(
        [...mock._mock_trash]
          .filter(([, entry]) => entry.vault_id === vault_id)
          .map(([trash_id, entry]) => ({
            trash_id,
            original_path: entry.path,
            is_dir: entry.is_dir,
            is_copy: entry.is_copy ?? false,
            deleted_at_ms: entry.deleted_at_ms ?? 0,
            expires_at_ms: (entry.deleted_at_ms ?? 0) + 7 * 24 * 60 * 60 * 1000,
          })),
      );
    },
    delete_trashed_entries(vault_id: VaultId, trash_ids: string[]) {
      mock._calls.delete_trashed_entries.push({ vault_id, trash_ids });
      for (const trash_id of trash_ids) mock._mock_trash.delete(trash_id);
      return Promise.resolve();
    },
    purge_expired_trash(vault_id: VaultId) {
      mock._calls.purge_expired_trash.push(vault_id);
      return Promise.resolve(0);
    },
    rename_note(
      vault_id: VaultId,
      old_path: NotePath,
      new_path: NotePath,
    ): Promise<void> {
      mock._calls.rename_note.push({ vault_id, from: old_path, to: new_path });
      const current = mock._mock_notes.get(vault_id) || [];
      const updated = current.map((note) =>
        note.path === old_path
          ? { ...note, path: new_path, id: new_path }
          : note,
      );
      mock._mock_notes.set(vault_id, updated);
      return Promise.resolve();
    },
    create_folder(
      vault_id: VaultId,
      parent_path: string,
      folder_name: string,
    ): Promise<void> {
      mock._calls.create_folder.push({ vault_id, parent_path, folder_name });
      const full_path = parent_path
        ? `${parent_path}/${folder_name}`
        : folder_name;
      const current = mock._mock_folders.get(vault_id) || [];
      if (!current.includes(full_path)) {
        mock._mock_folders.set(
          vault_id,
          [...current, full_path].sort((a, b) => a.localeCompare(b)),
        );
      }
      return Promise.resolve();
    },
    list_folder_contents(
      vault_id: VaultId,
      folder_path: string,
      offset: number,
      limit: number,
      _show_hidden_files: boolean = false,
    ): Promise<FolderContents> {
      const all_notes = mock._mock_notes.get(vault_id) || [];
      const all_folders = mock._mock_folders.get(vault_id) || [];
      const prefix = folder_path ? folder_path + "/" : "";

      const notes = all_notes.filter((note) => {
        if (!note.path.startsWith(prefix) && prefix !== "") return false;
        const remaining = prefix ? note.path.slice(prefix.length) : note.path;
        return !remaining.includes("/");
      });

      const subfolders = all_folders.filter((folder) => {
        if (!folder.startsWith(prefix) && prefix !== "") return false;
        const remaining = prefix ? folder.slice(prefix.length) : folder;
        return !remaining.includes("/");
      });

      const sorted_notes = [...notes].sort((a, b) =>
        a.path.localeCompare(b.path),
      );
      const sorted_folders = [...subfolders].sort((a, b) => a.localeCompare(b));
      const combined = [
        ...sorted_folders.map((path) => ({ kind: "folder" as const, path })),
        ...sorted_notes.map((note) => ({ kind: "note" as const, note })),
      ];

      const total_count = combined.length;
      const start = Math.min(offset, total_count);
      const end = Math.min(start + Math.max(limit, 0), total_count);
      const page = combined.slice(start, end);

      const paged_notes: NoteMeta[] = [];
      const paged_subfolders: string[] = [];
      for (const entry of page) {
        if (entry.kind === "folder") {
          paged_subfolders.push(entry.path);
        } else {
          paged_notes.push(entry.note);
        }
      }

      return Promise.resolve({
        notes: paged_notes,
        subfolders: paged_subfolders,
        files: [],
        total_count,
        has_more: end < total_count,
      });
    },
    clear_folder_cache(_vault_id: VaultId) {
      return Promise.resolve();
    },
    rename_folder(vault_id: VaultId, from_path: string, to_path: string) {
      mock._calls.rename_folder.push({ vault_id, from_path, to_path });
      const current = mock._mock_folders.get(vault_id) || [];
      const updated = current.map((path) =>
        path === from_path ? to_path : path,
      );
      mock._mock_folders.set(vault_id, updated);
      return Promise.resolve();
    },
    delete_folder(vault_id: VaultId, folder_path: string) {
      mock._calls.delete_folder.push({ vault_id, folder_path });
      const current_folders = mock._mock_folders.get(vault_id) || [];
      const current_notes = mock._mock_notes.get(vault_id) || [];
      const is_inside = (path: string) =>
        is_path_same_or_descendant(path, folder_path);
      mock._mock_folders.set(
        vault_id,
        current_folders.filter((path) => !is_inside(path)),
      );
      mock._mock_notes.set(
        vault_id,
        current_notes.filter((note) => !is_inside(note.path)),
      );
      return Promise.resolve(
        add_trash_entry({
          vault_id,
          path: folder_path,
          is_dir: true,
          notes: current_notes.filter((note) => is_inside(note.path)),
          folders: current_folders.filter(is_inside),
        }),
      );
    },
    get_folder_stats(
      vault_id: VaultId,
      folder_path: string,
    ): Promise<FolderStats> {
      mock._calls.get_folder_stats.push({ vault_id, folder_path });
      return Promise.resolve({ note_count: 0, folder_count: 0 });
    },
    move_items(
      vault_id: VaultId,
      items: MoveItem[],
      target_folder: string,
      on_conflict: MoveConflictPolicy,
    ): Promise<MoveItemResult[]> {
      mock._calls.move_items.push({
        vault_id,
        items,
        target_folder,
        on_conflict,
      });
      const folder_prefix = target_folder ? `${target_folder}/` : "";
      const current_notes = mock._mock_notes.get(vault_id) || [];
      const current_folders = mock._mock_folders.get(vault_id) || [];

      const next_notes = [...current_notes];
      const next_folders = [...current_folders];
      const results: MoveItemResult[] = [];

      for (const item of items) {
        const leaf = item.path.split("/").at(-1) ?? item.path;
        const new_path = `${folder_prefix}${leaf}`;
        if (item.path === new_path) {
          results.push({
            path: item.path,
            new_path,
            success: false,
            error: "item already in target folder",
            target_exists: false,
            replaced_trash_id: null,
          });
          continue;
        }

        if (item.is_folder) {
          const old_prefix = `${item.path}/`;
          const new_prefix = `${new_path}/`;
          for (let i = 0; i < next_folders.length; i += 1) {
            const folder = next_folders[i];
            if (!folder) continue;
            if (folder === item.path) {
              next_folders[i] = new_path;
            } else if (folder.startsWith(old_prefix)) {
              next_folders[i] =
                `${new_prefix}${folder.slice(old_prefix.length)}`;
            }
          }
          for (let i = 0; i < next_notes.length; i += 1) {
            const note = next_notes[i];
            if (!note || !note.path.startsWith(old_prefix)) continue;
            const updated_path = `${new_prefix}${note.path.slice(old_prefix.length)}`;
            next_notes[i] = {
              ...note,
              id: updated_path as NoteId,
              path: updated_path as NotePath,
            };
          }
          results.push({
            path: item.path,
            new_path,
            success: true,
            error: null,
            target_exists: false,
            replaced_trash_id: null,
          });
          continue;
        }

        const note_index = next_notes.findIndex(
          (note) => note.path === item.path,
        );
        if (note_index < 0) {
          results.push({
            path: item.path,
            new_path,
            success: false,
            error: "source not found",
            target_exists: false,
            replaced_trash_id: null,
          });
          continue;
        }
        const note = next_notes[note_index];
        if (!note) continue;
        next_notes[note_index] = {
          ...note,
          id: new_path as NoteId,
          path: new_path as NotePath,
        };
        results.push({
          path: item.path,
          new_path,
          success: true,
          error: null,
          target_exists: false,
          replaced_trash_id: null,
        });
      }

      mock._mock_notes.set(vault_id, next_notes);
      mock._mock_folders.set(
        vault_id,
        Array.from(new Set(next_folders)).sort((a, b) => a.localeCompare(b)),
      );
      return Promise.resolve(results);
    },
  };
  return mock;
}

export function create_mock_index_port(): WorkspaceIndexPort & {
  _mock_note_paths_by_prefix: Map<string, string[]>;
  _calls: {
    cancel_index: VaultId[];
    sync_index: VaultId[];
    sync_index_paths: {
      vault_id: VaultId;
      changed_paths: string[];
      removed_paths: string[];
    }[];
    rebuild_index: VaultId[];
    embed_sync: VaultId[];
    list_note_paths_by_prefix: { vault_id: VaultId; prefix: string }[];
    upsert_note: { vault_id: VaultId; note_id: NoteId }[];
    remove_note: { vault_id: VaultId; note_id: NoteId }[];
    remove_notes: { vault_id: VaultId; note_ids: NoteId[] }[];
    rename_note_path: {
      vault_id: VaultId;
      old_path: NoteId;
      new_path: NoteId;
    }[];
    remove_notes_by_prefix: { vault_id: VaultId; prefix: string }[];
    rename_folder_paths: {
      vault_id: VaultId;
      old_prefix: string;
      new_prefix: string;
    }[];
  };
} {
  const mock = {
    _mock_note_paths_by_prefix: new Map<string, string[]>(),
    _calls: {
      cancel_index: [] as VaultId[],
      sync_index: [] as VaultId[],
      sync_index_paths: [] as {
        vault_id: VaultId;
        changed_paths: string[];
        removed_paths: string[];
      }[],
      rebuild_index: [] as VaultId[],
      embed_sync: [] as VaultId[],
      list_note_paths_by_prefix: [] as { vault_id: VaultId; prefix: string }[],
      upsert_note: [] as { vault_id: VaultId; note_id: NoteId }[],
      remove_note: [] as { vault_id: VaultId; note_id: NoteId }[],
      remove_notes: [] as { vault_id: VaultId; note_ids: NoteId[] }[],
      rename_note_path: [] as {
        vault_id: VaultId;
        old_path: NoteId;
        new_path: NoteId;
      }[],
      remove_notes_by_prefix: [] as { vault_id: VaultId; prefix: string }[],
      rename_folder_paths: [] as {
        vault_id: VaultId;
        old_prefix: string;
        new_prefix: string;
      }[],
    },
    cancel_index(vault_id: VaultId) {
      mock._calls.cancel_index.push(vault_id);
      return Promise.resolve();
    },
    sync_index(vault_id: VaultId) {
      mock._calls.sync_index.push(vault_id);
      return Promise.resolve();
    },
    rebuild_index(vault_id: VaultId) {
      mock._calls.rebuild_index.push(vault_id);
      return Promise.resolve();
    },
    list_note_paths_by_prefix(vault_id: VaultId, prefix: string) {
      mock._calls.list_note_paths_by_prefix.push({ vault_id, prefix });
      const key = `${String(vault_id)}::${prefix}`;
      return Promise.resolve(mock._mock_note_paths_by_prefix.get(key) ?? []);
    },
    upsert_note(vault_id: VaultId, note_id: NoteId) {
      mock._calls.upsert_note.push({ vault_id, note_id });
      return Promise.resolve();
    },
    remove_note(vault_id: VaultId, note_id: NoteId) {
      mock._calls.remove_note.push({ vault_id, note_id });
      return Promise.resolve();
    },
    remove_notes(vault_id: VaultId, note_ids: NoteId[]) {
      mock._calls.remove_notes.push({ vault_id, note_ids });
      return Promise.resolve();
    },
    rename_note_path(vault_id: VaultId, old_path: NoteId, new_path: NoteId) {
      mock._calls.rename_note_path.push({ vault_id, old_path, new_path });
      return Promise.resolve();
    },
    remove_notes_by_prefix(vault_id: VaultId, prefix: string) {
      mock._calls.remove_notes_by_prefix.push({ vault_id, prefix });
      return Promise.resolve();
    },
    rename_folder_paths(
      vault_id: VaultId,
      old_prefix: string,
      new_prefix: string,
    ) {
      mock._calls.rename_folder_paths.push({
        vault_id,
        old_prefix,
        new_prefix,
      });
      return Promise.resolve();
    },
    subscribe_index_progress() {
      return () => {};
    },
    subscribe_vault_scan_stats() {
      return () => {};
    },
    subscribe_embedding_progress() {
      return () => {};
    },
    rebuild_embeddings() {
      return Promise.resolve();
    },
    embed_sync(vault_id: VaultId) {
      mock._calls.embed_sync.push(vault_id);
      return Promise.resolve();
    },
    sync_index_paths(
      vault_id: VaultId,
      changed_paths: string[],
      removed_paths: string[],
    ) {
      mock._calls.sync_index_paths.push({
        vault_id,
        changed_paths,
        removed_paths,
      });
      return Promise.resolve();
    },
    find_notes_by_name() {
      return Promise.resolve([]);
    },
  };
  return mock;
}

export function create_mock_watcher_port(): WatcherPort & {
  _calls: {
    watch_vault: VaultId[];
    unwatch_vault: number;
  };
  _emit: (event: VaultFsEvent) => void;
} {
  let handler: ((event: VaultFsEvent) => void) | null = null;
  const mock = {
    _calls: {
      watch_vault: [] as VaultId[],
      unwatch_vault: 0,
    },
    _emit(event: VaultFsEvent) {
      handler?.(event);
    },
    watch_vault(vault_id: VaultId) {
      mock._calls.watch_vault.push(vault_id);
      return Promise.resolve();
    },
    unwatch_vault() {
      mock._calls.unwatch_vault += 1;
      return Promise.resolve();
    },
    subscribe_fs_events(callback: (event: VaultFsEvent) => void) {
      handler = callback;
      return () => {
        handler = null;
      };
    },
  };
  return mock;
}

export function create_mock_search_port(): SearchPort {
  return {
    search_notes: () => Promise.resolve([]),
    suggest_wiki_links: () => Promise.resolve([]),
    suggest_planned_links: () => Promise.resolve([]),
    get_note_links_snapshot: () =>
      Promise.resolve({
        backlinks: [],
        outlinks: [],
        orphan_links: [],
        attachments: [],
      }),
    extract_local_note_links: () =>
      Promise.resolve({ outlink_paths: [], external_links: [] }),
    find_link_sources: () => Promise.resolve([]),
    rewrite_note_links: (_vault_id: VaultId, markdown: string) =>
      Promise.resolve({ markdown, changed: false }),
    resolve_note_link: () => Promise.resolve(null),
    resolve_wiki_link: () => Promise.resolve(null),
    find_similar_notes: () => Promise.resolve([]),
    find_missing_links: () => Promise.resolve([]),
    semantic_search: () => Promise.resolve([]),
    hybrid_search: () => Promise.resolve({ hits: [], keyword_only: null }),
    search_blocks: () => Promise.resolve([]),
    semantic_search_batch: () => Promise.resolve([]),
    get_embedding_status: () =>
      Promise.resolve({
        total_notes: 0,
        embedded_notes: 0,
        eligible_notes: 0,
        embedded_eligible_notes: 0,
        skipped_notes: 0,
        embed_attempt_completed: false,
        embedding_enabled: true,
        model_version: "unavailable",
        is_embedding: false,
      }),
    rebuild_embeddings: () => Promise.resolve(),
    get_note_stats: () =>
      Promise.resolve({
        word_count: 0,
        char_count: 0,
        heading_count: 0,
        outlink_count: 0,
        reading_time_secs: 0,
        task_count: 0,
        tasks_done: 0,
        tasks_todo: 0,
        next_due_date: null,
        last_indexed_at: 0,
      }),
    get_indexed_body: () => Promise.resolve(null),
    get_file_cache: () => Promise.resolve({} as FileCache),
    search_headings: () => Promise.resolve([]),
    query_sections: () => Promise.resolve([]),
    load_smart_link_rules: () => Promise.resolve([]),
    save_smart_link_rules: () => Promise.resolve(),
    compute_smart_link_suggestions: () => Promise.resolve([]),
    compute_smart_link_vault_edges: () => Promise.resolve([]),
  };
}

export function create_mock_saved_query_port() {
  return {
    list: () => Promise.resolve([]),
    read: () => Promise.resolve(""),
    write: () => Promise.resolve(),
    remove: () => Promise.resolve(),
  };
}

export function create_mock_ports() {
  return {
    vault: create_mock_vault_port(),
    notes: create_mock_notes_port(),
    index: create_mock_index_port(),
    saved_query: create_mock_saved_query_port(),
  };
}
