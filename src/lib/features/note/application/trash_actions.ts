import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { restore_trashed_entry } from "$lib/features/folder";
import { toast_error } from "$lib/shared/ui/error_toast";

export function register_trash_actions(input: ActionRegistrationInput) {
  const { registry, stores, services } = input;

  registry.register({
    id: ACTION_IDS.trash_open,
    label: "Recently Deleted",
    execute: async () => {
      stores.ui.trash_dialog = { open: true, pending_delete: null };
      await services.note.load_trash();
    },
  });

  registry.register({
    id: ACTION_IDS.trash_close,
    label: "Close Recently Deleted",
    execute: () => {
      stores.ui.trash_dialog = { open: false, pending_delete: null };
    },
  });

  registry.register({
    id: ACTION_IDS.trash_restore,
    label: "Restore From Trash",
    execute: async (trash_id: unknown) => {
      const entry = stores.notes.trashed_entries.find(
        (candidate) => candidate.trash_id === trash_id,
      );
      if (!entry || stores.op.is_pending("note.restore")) return;
      await restore_trashed_entry(input, entry);
      await input.workspace_reconcile?.({ refresh_tree: true });
      await services.note.load_trash();
    },
  });

  registry.register({
    id: ACTION_IDS.trash_request_delete,
    label: "Request Delete From Trash",
    execute: (request: unknown) => {
      stores.ui.trash_dialog.pending_delete = request as {
        trash_ids: string[];
        label: string;
      };
    },
  });

  registry.register({
    id: ACTION_IDS.trash_cancel_delete,
    label: "Cancel Delete From Trash",
    execute: () => {
      stores.ui.trash_dialog.pending_delete = null;
    },
  });

  registry.register({
    id: ACTION_IDS.trash_confirm_delete,
    label: "Delete From Trash",
    execute: async () => {
      const request = stores.ui.trash_dialog.pending_delete;
      if (!request || stores.op.is_pending("note.trash_delete")) return;
      const result = await services.note.delete_trashed_entries(
        request.trash_ids,
      );
      if (result.status === "failed") {
        toast_error(`Couldn't delete ${request.label}`, result.error);
      }
      stores.ui.trash_dialog.pending_delete = null;
      await services.note.load_trash();
    },
  });
}
