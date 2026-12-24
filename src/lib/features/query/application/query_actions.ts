import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { QueryService } from "./query_service";
import { delete_saved_file_with_undo } from "$lib/features/folder";
import { query_name_from_path } from "../domain/saved_query";
import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";

export function register_query_actions(
  registry: ActionRegistry,
  query_service: QueryService,
  ui_store: UIStore,
  undo_input: ActionRegistrationInput,
) {
  registry.register({
    id: ACTION_IDS.query_execute,
    label: "Execute Query",
    execute: async (query_text: unknown) => {
      if (typeof query_text !== "string") return;
      await query_service.execute(query_text);
    },
  });

  registry.register({
    id: ACTION_IDS.query_clear,
    label: "Clear Query",
    execute: () => {
      query_service.clear();
    },
  });

  registry.register({
    id: ACTION_IDS.query_toggle_panel,
    label: "Toggle Query Panel",
    execute: () => {
      ui_store.toggle_view("query");
    },
  });

  registry.register({
    id: ACTION_IDS.query_open,
    label: "Query Notes",
    execute: () => {
      ui_store.show_view("query");
    },
  });

  registry.register({
    id: ACTION_IDS.query_save,
    label: "Save Query",
    execute: async (name: unknown) => {
      if (typeof name !== "string") return;
      await query_service.save(name);
    },
  });

  registry.register({
    id: ACTION_IDS.query_save_cancel,
    label: "Cancel Save Query",
    execute: () => {
      query_service.reset_save_op();
    },
  });

  registry.register({
    id: ACTION_IDS.query_load,
    label: "Load Saved Query",
    execute: async (path: unknown) => {
      if (typeof path !== "string") return;
      await query_service.load(path);
    },
  });

  registry.register({
    id: ACTION_IDS.query_delete_saved,
    label: "Delete Saved Query",
    execute: async (path: unknown) => {
      if (typeof path !== "string") return;
      const is_deleted = await delete_saved_file_with_undo(
        undo_input,
        { path, label: query_name_from_path(path) },
        () => query_service.delete_saved(path),
      );
      if (!is_deleted) await query_service.list_saved();
    },
  });

  registry.register({
    id: ACTION_IDS.query_list_saved,
    label: "List Saved Queries",
    execute: async () => {
      await query_service.list_saved();
    },
  });
}
