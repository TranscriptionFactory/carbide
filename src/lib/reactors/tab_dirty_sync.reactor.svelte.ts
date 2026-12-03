import type { EditorStore } from "$lib/features/editor";
import type { TabStore } from "$lib/features/tab";
import type { TabService } from "$lib/features/tab";
import { is_draft_note_path } from "$lib/features/note";
import type { OpenNoteState } from "$lib/shared/types/editor";
import type { Tab } from "$lib/features/tab";
import type { SecondaryEditorManager } from "$lib/features/tab";

export function resolve_tab_dirty_sync(
  open_note: OpenNoteState | null,
  active_tab: Tab | null,
): { tab_id: string; is_dirty: boolean } | null {
  if (!open_note || !active_tab) return null;
  if (active_tab.kind !== "note") return null;
  if (open_note.meta.path !== active_tab.note_path) return null;
  return {
    tab_id: active_tab.id,
    is_dirty: is_draft_note_path(open_note.meta.path) || open_note.is_dirty,
  };
}

export function create_tab_dirty_sync_reactor(
  editor_store: EditorStore,
  tab_store: TabStore,
  tab_service: TabService,
  secondary_editor_manager: SecondaryEditorManager,
): () => void {
  return $effect.root(() => {
    $effect(() => {
      const active_tab = tab_store.active_tab;
      if (active_tab?.pane !== "primary") return;
      const sync_target = resolve_tab_dirty_sync(
        editor_store.open_note,
        active_tab,
      );
      if (!sync_target) return;
      tab_service.sync_dirty_state(sync_target.tab_id, sync_target.is_dirty);
    });
    $effect(() => {
      const secondary_tab = tab_store.secondary_tab;
      const sync_target = resolve_tab_dirty_sync(
        secondary_editor_manager.get_open_note(),
        secondary_tab,
      );
      if (!sync_target) return;
      const primary_copy = resolve_tab_dirty_sync(
        editor_store.open_note,
        secondary_tab,
      );
      tab_service.sync_dirty_state(
        sync_target.tab_id,
        sync_target.is_dirty || (primary_copy?.is_dirty ?? false),
      );
    });
  });
}
