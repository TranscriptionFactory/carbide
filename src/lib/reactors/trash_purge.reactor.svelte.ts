import type { VaultStore } from "$lib/features/vault";
import type { NoteService } from "$lib/features/note";

export function create_trash_purge_reactor(
  vault_store: VaultStore,
  note_service: NoteService,
) {
  return $effect.root(() => {
    $effect(() => {
      if (vault_store.active_vault_id) {
        void note_service.purge_expired_trash();
      }
    });
  });
}
