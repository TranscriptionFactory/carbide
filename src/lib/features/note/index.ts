export { register_file_actions } from "$lib/features/note/application/file_actions";
export { register_note_actions } from "$lib/features/note/application/note_actions";
export { NoteService } from "$lib/features/note/application/note_service";
export { NotesStore } from "$lib/features/note/state/note_store.svelte";
export { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
export {
  create_untitled_open_note,
  is_draft_note_path,
} from "$lib/features/note/domain/ensure_open_note";
export {
  to_markdown_asset_target,
  resolve_relative_asset_path,
} from "$lib/features/note/domain/asset_markdown_path";
export {
  carbide_asset_url,
  carbide_file_asset_url,
} from "$lib/features/note/domain/asset_url";
export { note_path_exists } from "$lib/features/note/domain/note_path_exists";
export { resolve_existing_note_path } from "$lib/features/note/domain/note_lookup";
export { sanitize_note_name } from "$lib/features/note/domain/sanitize_note_name";
export { extract_note_title } from "$lib/features/note/domain/extract_note_title";
export { format_note_name } from "$lib/features/note/domain/format_note_name";
export type {
  AssetsPort,
  FolderStats,
  NotesPort,
  RestoredEntry,
  TrashedEntry,
  WriteImageAssetInput,
} from "$lib/features/note/ports";
export { create_notes_tauri_adapter } from "$lib/features/note/adapters/notes_tauri_adapter";
export { create_assets_tauri_adapter } from "$lib/features/note/adapters/assets_tauri_adapter";
export { default as NoteEditor } from "$lib/features/note/ui/note_editor.svelte";
export { default as NoteDetailsDialog } from "$lib/features/note/ui/note_details_dialog.svelte";
export { default as DeleteNoteDialog } from "$lib/features/note/ui/delete_note_dialog.svelte";
export { default as RenameNoteDialog } from "$lib/features/note/ui/rename_note_dialog.svelte";
export { default as SaveNoteDialog } from "$lib/features/note/ui/save_note_dialog.svelte";
export { default as ImagePasteDialog } from "$lib/features/note/ui/image_paste_dialog.svelte";
export { default as TrashDialog } from "$lib/features/note/ui/trash_dialog.svelte";
export type { TrashListEntry } from "$lib/features/note/types/trash";
export type { NoteMeta, NoteDoc } from "$lib/shared/types/note";
export type {
  DeletedItem,
  RemovedSubtree,
} from "$lib/features/note/state/note_store.svelte";
export type {
  NoteOpenResult,
  NoteSaveResult,
  FileTrashResult,
  TrashDeleteResult,
} from "$lib/features/note/types/note_service_result";
