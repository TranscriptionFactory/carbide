import type { TabStore } from "$lib/features/tab";
import type { TabService } from "$lib/features/tab";
import { toast_error } from "$lib/shared/ui/error_toast";
import { note_name_from_path } from "$lib/shared/utils/path";

export function create_secondary_note_load_reactor(
  tab_store: TabStore,
  tab_service: TabService,
): () => void {
  return $effect.root(() => {
    $effect(() => {
      const secondary = tab_store.secondary_tab;
      if (!secondary || secondary.kind !== "note") return;
      if (tab_store.get_cached_note(secondary.id)) return;
      void tab_service.load_secondary_note().then((failure) => {
        if (!failure) return;
        toast_error(
          `Couldn't open ${note_name_from_path(failure.note_path)}`,
          failure.error,
        );
      });
    });
  });
}
