import type { TabStore } from "$lib/features/tab";
import type { VaultStore } from "$lib/features/vault";
import type { TabService } from "$lib/features/tab";
import type { VaultId } from "$lib/shared/types/ids";
import { create_persisted_snapshot_controller } from "$lib/reactors/persisted_snapshot";

const TAB_PERSIST_DELAY_MS = 1000;

type PersistedTabEntry = {
  p: string;
  pin: boolean;
  pane?: string;
  q?: string;
};

type PersistedTabSnapshot = {
  tabs: PersistedTabEntry[];
  active: string | null;
  secondary_active: string | null;
  active_pane: string;
  split_direction: string;
};

export function create_tab_persist_reactor(
  tab_store: TabStore,
  vault_store: VaultStore,
  tab_service: TabService,
): () => void {
  let active_vault_id: VaultId | null = null;
  const persist = create_persisted_snapshot_controller<PersistedTabSnapshot>({
    delay_ms: TAB_PERSIST_DELAY_MS,
    serialize: (snapshot) => JSON.stringify(snapshot),
    save: () => tab_service.save_tabs(),
  });

  function current_snapshot(): PersistedTabSnapshot {
    return {
      tabs: tab_store.tabs.map((t) => {
        const entry: PersistedTabEntry = {
          p:
            t.kind === "note"
              ? t.note_path
              : t.kind === "document"
                ? t.file_path
                : t.id,
          pin: t.is_pinned,
        };
        if (t.pane === "secondary") entry.pane = "secondary";
        if (t.kind === "search_graph") entry.q = t.query;
        return entry;
      }),
      active: tab_store.active_tab_id,
      secondary_active: tab_store.secondary_active_tab_id,
      active_pane: tab_store.active_pane,
      split_direction: tab_store.split_direction,
    };
  }

  function flush_current() {
    if (!active_vault_id) {
      persist.clear_pending();
      return;
    }
    persist.persist_now(current_snapshot(), {
      force: true,
      next_saved_serialized: null,
    });
  }

  return $effect.root(() => {
    $effect(() => {
      const vault_id = vault_store.vault?.id ?? null;
      const _tabs = tab_store.tabs;
      const _active = tab_store.active_tab_id;
      const _secondary_active = tab_store.secondary_active_tab_id;

      // The stores already belong to the new vault here. The vault actions save
      // the tabs of the old vault before they change it.
      if (vault_id !== active_vault_id) {
        persist.clear_pending();
        active_vault_id = vault_id;
        persist.reset_saved();
      }

      if (!vault_id || !vault_store.is_vault_mode) return;
      persist.schedule(current_snapshot());
    });

    return () => {
      flush_current();
    };
  });
}
