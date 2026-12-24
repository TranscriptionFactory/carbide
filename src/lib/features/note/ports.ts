import type {
  MarkdownText,
  NoteId,
  NotePath,
  VaultId,
  AssetPath,
} from "$lib/shared/types/ids";
import type { NoteDoc, NoteMeta } from "$lib/shared/types/note";
import type { WriteAndIndexResult } from "$lib/generated/bindings";
import type {
  FolderContents,
  FolderStats,
  MoveConflictPolicy,
  MoveItem,
  MoveItemResult,
} from "$lib/shared/types/filetree";

export type { FolderStats } from "$lib/shared/types/filetree";
import type { TrashListEntry } from "$lib/features/note/types/trash";
import type { PastedImagePayload } from "$lib/shared/types/editor";

export type TrashedEntry = {
  trash_id: string;
};

export type RestoredEntry = {
  path: string;
  is_dir: boolean;
  note_paths: string[];
};

export type WriteImageAssetInput = {
  note_path: NotePath;
  image: PastedImagePayload;
  custom_filename?: string;
  attachment_folder?: string;
  target_folder?: string;
  save_to_target_folder?: boolean;
  subfolder?: string;
};

export interface AssetsPort {
  resolve_asset_url(
    vault_id: VaultId,
    asset_path: AssetPath,
  ): string | Promise<string>;
  write_image_asset(
    vault_id: VaultId,
    input: WriteImageAssetInput,
  ): Promise<AssetPath>;
  search_assets(
    vault_id: VaultId,
    query: string,
    limit: number,
  ): Promise<string[]>;
  list_files_by_extension(
    vault_id: VaultId,
    extension: string,
  ): Promise<string[]>;
  invalidate_asset_cache(vault_id: VaultId, asset_path: string): Promise<void>;
}

export interface NotesPort {
  pick_save_file_path(default_name: string): Promise<string | null>;
  confirm_file_overwrite(path: string): Promise<boolean>;
  copy_file(
    vault_id: VaultId,
    from: string,
    to: string,
    overwrite: boolean,
  ): Promise<void>;
  list_notes(vault_id: VaultId): Promise<NoteMeta[]>;
  list_folders(vault_id: VaultId): Promise<string[]>;
  read_note(vault_id: VaultId, note_id: NoteId): Promise<NoteDoc>;
  write_note(
    vault_id: VaultId,
    note_id: NoteId,
    markdown: MarkdownText,
    expected_mtime_ms?: number,
  ): Promise<number>;
  write_and_index_note(
    vault_id: VaultId,
    note_id: NoteId,
    markdown: MarkdownText,
    expected_mtime_ms?: number,
    wait_for_index?: boolean,
  ): Promise<WriteAndIndexResult>;
  create_note(
    vault_id: VaultId,
    note_path: NotePath,
    initial_markdown: MarkdownText,
  ): Promise<NoteMeta>;
  create_folder(
    vault_id: VaultId,
    parent_path: string,
    folder_name: string,
  ): Promise<void>;
  rename_note(vault_id: VaultId, from: NotePath, to: NotePath): Promise<void>;
  delete_note(vault_id: VaultId, note_id: NoteId): Promise<TrashedEntry>;
  rename_folder(
    vault_id: VaultId,
    from_path: string,
    to_path: string,
  ): Promise<void>;
  delete_folder(vault_id: VaultId, folder_path: string): Promise<TrashedEntry>;
  restore_trashed_entry(
    vault_id: VaultId,
    trash_id: string,
  ): Promise<RestoredEntry>;
  list_trash(vault_id: VaultId): Promise<TrashListEntry[]>;
  delete_trashed_entries(vault_id: VaultId, trash_ids: string[]): Promise<void>;
  purge_expired_trash(vault_id: VaultId): Promise<number>;
  list_folder_contents(
    vault_id: VaultId,
    folder_path: string,
    offset: number,
    limit: number,
    show_hidden_files: boolean,
  ): Promise<FolderContents>;
  clear_folder_cache(vault_id: VaultId): Promise<void>;
  get_folder_stats(
    vault_id: VaultId,
    folder_path: string,
  ): Promise<FolderStats>;
  move_items(
    vault_id: VaultId,
    items: MoveItem[],
    target_folder: string,
    on_conflict: MoveConflictPolicy,
  ): Promise<MoveItemResult[]>;
}
