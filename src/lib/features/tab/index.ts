export { register_tab_actions } from "$lib/features/tab/application/tab_actions";
export { register_navigation_history_actions } from "$lib/features/tab/application/navigation_history_actions";
export { TabService } from "$lib/features/tab/application/tab_service";
export { SecondaryEditorManager } from "$lib/features/tab/application/secondary_editor_manager.svelte";
export type { NotePlace } from "$lib/features/tab/application/secondary_editor_manager.svelte";
export {
  capture_active_tab_snapshot,
  open_active_tab_note,
  close_removed_note,
  ensure_tab_capacity,
  try_open_tab,
  open_note_in_secondary,
  open_existing_note_tab,
  save_dirty_tab,
} from "$lib/features/tab/application/tab_action_helpers";
export {
  TabStore,
  tab_file_path,
} from "$lib/features/tab/state/tab_store.svelte";
export type { ClosedTabsSnapshot } from "$lib/features/tab/state/tab_store.svelte";
export { default as TabBar } from "$lib/features/tab/ui/tab_bar.svelte";
export { default as OpenEditorsSection } from "$lib/features/tab/ui/open_editors_section.svelte";
export { default as TabCloseConfirmDialog } from "$lib/features/tab/ui/tab_close_confirm_dialog.svelte";
export { default as SecondaryNoteEditor } from "$lib/features/tab/ui/secondary_note_editor.svelte";
export { default as SplitDropZone } from "$lib/features/tab/ui/split_drop_zone.svelte";
export type {
  Tab,
  TabId,
  Pane,
  PersistedTab,
  PersistedTabState,
  ClosedTabEntry,
  NavigationEntry,
} from "$lib/features/tab/types/tab";
export { assistant_session_tab_id } from "$lib/features/tab/domain/assistant_session_tab";
export {
  ASSISTANT_PROPOSALS_TAB_ID,
  ASSISTANT_PROPOSALS_TAB_TITLE,
} from "$lib/features/tab/domain/assistant_proposals_tab";
export {
  SETTINGS_TAB_ID,
  SETTINGS_TAB_TITLE,
} from "$lib/features/tab/domain/settings_tab";
