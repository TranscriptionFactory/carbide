import type { UIStore } from "$lib/app";
import type { DailyNotesService } from "$lib/features/daily_notes";
import type { NotesStore } from "$lib/features/note";
import type { SearchStore } from "$lib/features/search";
import type { VaultStore } from "$lib/features/vault";
import { SIDEBAR_VIEWS } from "$lib/app/sidebar_views";
import { create_debounced_task_controller } from "$lib/reactors/debounced_task";

const CONTENT_CHANGE_DEBOUNCE_MS = 300;

export function create_daily_notes_dates_reactor(
  vault_store: VaultStore,
  ui_store: UIStore,
  search_store: SearchStore,
  notes_store: NotesStore,
  daily_notes_service: DailyNotesService,
): () => void {
  let last_scope: string | null = null;

  const refresh = create_debounced_task_controller<string>({
    run: (folder) => {
      void daily_notes_service.refresh_indexed_notes(folder);
    },
  });

  return $effect.root(() => {
    $effect(() => {
      const vault_id = vault_store.active_vault_id;
      const folder = ui_store.editor_settings.daily_notes_folder;

      if (!vault_id || !ui_store.is_view_visible(SIDEBAR_VIEWS.daily_notes)) {
        last_scope = null;
        refresh.cancel();
        return;
      }

      void search_store.index_completions;
      void notes_store.notes;

      const scope = `${vault_id}\n${folder}`;
      const delay_ms = scope === last_scope ? CONTENT_CHANGE_DEBOUNCE_MS : 0;
      last_scope = scope;
      refresh.schedule(folder, delay_ms);
    });

    return () => {
      refresh.cancel();
    };
  });
}
