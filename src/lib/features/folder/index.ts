export { register_folder_actions } from "$lib/features/folder/application/folder_actions";
export { FolderService } from "$lib/features/folder/application/folder_service";
export {
  delete_with_undo,
  delete_saved_file_with_undo,
  restore_trashed_entry,
  undo_deleted_item,
} from "$lib/features/folder/application/deleted_item_undo";
export {
  clear_folder_filetree_state,
  remap_focused_path,
  set_load_state,
  set_pagination,
} from "$lib/features/folder/application/filetree_action_helpers";
export {
  build_filetree,
  sort_tree,
  get_invalid_drop_reason,
  is_valid_drop_target,
  move_destination_path,
} from "$lib/features/folder/domain/filetree";
export {
  NAMED_COLOR_OPTIONS,
  sanitize_note_color,
  sanitize_note_icon,
} from "$lib/features/folder/domain/note_visuals";
export {
  is_external_file_drag,
  resolve_external_drop_folder,
  uniquify_note_path,
} from "$lib/features/folder/domain/external_import";
export { flatten_filetree } from "$lib/features/folder/domain/flatten_filetree";
export { filter_filetree } from "$lib/features/folder/domain/filter_filetree";
export { resolve_entry_target } from "$lib/features/folder/domain/drilldown";
export { derive_starred_tree } from "$lib/features/folder/domain/derive_starred_tree";
export { default as CreateFolderDialog } from "$lib/features/folder/ui/create_folder_dialog.svelte";
export { default as RenameFolderDialog } from "$lib/features/folder/ui/rename_folder_dialog.svelte";
export { default as FiletreeMoveConflictDialog } from "$lib/features/folder/ui/filetree_move_conflict_dialog.svelte";
export { default as MoveItemsDialog } from "$lib/features/folder/ui/move_items_dialog.svelte";
export { default as VirtualFileTree } from "$lib/features/folder/ui/virtual_file_tree.svelte";
export { default as PathBreadcrumb } from "$lib/features/folder/ui/path_breadcrumb.svelte";
export { default as DrillDownFileTree } from "$lib/features/folder/ui/drilldown_file_tree.svelte";
export { default as RecentsFileView } from "$lib/features/folder/ui/recents_file_view.svelte";
export { register_recents_actions } from "$lib/features/folder/application/recents_actions";
export { RecentsStore } from "$lib/features/folder/state/recents_store.svelte";
export {
  build_recents_query,
  default_direction,
} from "$lib/features/folder/domain/recents";
export type {
  RecentsSort,
  RecentsPeriod,
  SortDirection,
} from "$lib/features/folder/domain/recents";
export type {
  FolderMutationResult,
  FolderMoveResult,
} from "$lib/features/folder/types/folder_service_result";
export { flush_dirty_buffers_under } from "$lib/features/folder/application/deleted_item_undo";
