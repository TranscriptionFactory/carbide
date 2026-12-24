import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { BasesService } from "./bases_service";
import type { BasesStore } from "../state/bases_store.svelte";
import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { VaultStore } from "$lib/features/vault";
import type { TabStore } from "$lib/features/tab";
import { delete_saved_file_with_undo } from "$lib/features/folder";
import { note_name_from_path } from "$lib/shared/utils/path";
import { BASES_TAB_ID, BASES_TAB_TITLE } from "../domain/bases_tab";

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

export function register_bases_actions(
  registry: ActionRegistry,
  bases_service: BasesService,
  bases_store: BasesStore,
  vault_store: VaultStore,
  ui_store: UIStore,
  tab_store: TabStore,
  undo_input: ActionRegistrationInput,
) {
  registry.register({
    id: ACTION_IDS.bases_toggle_panel,
    label: "Toggle Bases Panel",
    execute: () => {
      ui_store.toggle_view("bases");
    },
  });

  registry.register({
    id: ACTION_IDS.bases_refresh,
    label: "Refresh Bases",
    execute: async () => {
      const vault_id = vault_store.active_vault_id;
      if (!vault_id) return;
      await bases_service.refresh_properties(vault_id);
      await bases_service.run_query(vault_id);
    },
  });

  registry.register({
    id: ACTION_IDS.bases_refresh_properties,
    label: "Refresh Bases Properties",
    execute: async () => {
      const vault_id = vault_store.active_vault_id;
      if (!vault_id) return;
      await bases_service.refresh_properties(vault_id);
    },
  });

  registry.register({
    id: ACTION_IDS.bases_save_view,
    label: "Save Base View",
    execute: async (...args: unknown[]) => {
      const vault_id = vault_store.active_vault_id;
      if (!vault_id) return;

      const name =
        typeof args[0] === "string" ? args[0] : bases_store.active_view_name;
      if (!name) return;

      const path = `.carbide/bases/${slugify(name)}.json`;
      await bases_service.save_view(vault_id, path, name);
      bases_store.active_view_name = name;
      await bases_service.list_views(vault_id);
    },
  });

  registry.register({
    id: ACTION_IDS.bases_load_view,
    label: "Load Base View",
    execute: async (...args: unknown[]) => {
      const vault_id = vault_store.active_vault_id;
      if (!vault_id) return;

      const path = typeof args[0] === "string" ? args[0] : null;
      if (!path) return;

      await bases_service.load_view(vault_id, path);
    },
  });

  registry.register({
    id: ACTION_IDS.bases_list_views,
    label: "List Saved Base Views",
    execute: async () => {
      const vault_id = vault_store.active_vault_id;
      if (!vault_id) return;
      await bases_service.list_views(vault_id);
    },
  });

  registry.register({
    id: ACTION_IDS.bases_delete_view,
    label: "Delete Base View",
    execute: async (...args: unknown[]) => {
      const vault_id = vault_store.active_vault_id;
      if (!vault_id) return;

      const path = typeof args[0] === "string" ? args[0] : null;
      if (!path) return;

      const view = bases_store.saved_views.find((entry) => entry.path === path);
      const is_deleted = await delete_saved_file_with_undo(
        undo_input,
        { path, label: view?.name ?? note_name_from_path(path) },
        () => bases_service.delete_view(vault_id, path),
      );
      if (!is_deleted) await bases_service.list_views(vault_id);
    },
  });

  registry.register({
    id: ACTION_IDS.bases_open_as_tab,
    label: "Open Bases in Tab",
    execute: () => {
      ui_store.hide_view("bases");
      undo_input.services.note.keep_unsaved_open_note();
      tab_store.open_bases_tab(BASES_TAB_ID, BASES_TAB_TITLE);
    },
  });

  registry.register({
    id: ACTION_IDS.bases_update_property,
    label: "Update Note Property",
    execute: async (...args: unknown[]) => {
      const vault_id = vault_store.active_vault_id;
      if (!vault_id) return;
      const [note_path, key, value] = args as [string, string, string];
      if (!note_path || !key || value === undefined) return;
      await bases_service.update_property(vault_id, note_path, key, value);
    },
  });
}
