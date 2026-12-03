import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { clear_folder_filetree_state } from "$lib/features/folder/application/filetree_action_helpers";
import type { DeletedItem, TrashDeleteResult } from "$lib/features/note";
import { open_active_tab_note, save_dirty_tab } from "$lib/features/tab";
import { toast } from "$lib/shared/ui/toast";
import { parent_folder_path } from "$lib/shared/utils/path";

const UNDO_TOAST_DURATION_MS = 10_000;

type DeleteTarget = {
  path: string;
  label: string;
};

function announce_deleted_item(
  input: ActionRegistrationInput,
  item: DeletedItem,
) {
  input.stores.notes.push_deleted_item(item);
  toast(`Deleted ${item.label}`, {
    duration: UNDO_TOAST_DURATION_MS,
    action: {
      label: "Undo",
      onClick: () => {
        void input.registry.execute(ACTION_IDS.note_undo_delete, item.trash_id);
      },
    },
  });
}

// Trash moves the on-disk file, so unsaved buffers are written first or Undo
// would restore a version without them.
async function flush_dirty_tabs_under(
  input: ActionRegistrationInput,
  path: string,
): Promise<boolean> {
  for (const tab of input.stores.tab.dirty_tabs_under_path(path)) {
    const result = await save_dirty_tab(input, tab.id, { raw: true });
    if (result !== "saved") return false;
  }
  return true;
}

export async function delete_with_undo(
  input: ActionRegistrationInput,
  target: DeleteTarget,
  run_delete: () => Promise<TrashDeleteResult>,
): Promise<boolean> {
  const { stores } = input;
  if (!(await flush_dirty_tabs_under(input, target.path))) {
    toast.error(`Could not delete ${target.label}`, {
      description:
        "Its unsaved changes could not be saved. Nothing was deleted.",
    });
    return false;
  }
  const closed_tabs = stores.tab.close_tabs_under_path(target.path);

  const result = await run_delete();
  if (result.status !== "deleted") {
    if (closed_tabs) {
      stores.tab.restore_closed_tabs(closed_tabs);
    }
    if (result.status === "failed") {
      toast.error(`Could not delete ${target.label}`, {
        description: result.error,
      });
    }
    return false;
  }

  clear_folder_filetree_state(input, parent_folder_path(target.path));
  if (closed_tabs) {
    await open_active_tab_note(input);
  }
  announce_deleted_item(input, {
    ...target,
    trash_id: result.trash_id,
    removed: result.removed,
    closed_tabs,
  });
  return true;
}

export async function undo_deleted_item(
  input: ActionRegistrationInput,
  trash_id?: string,
) {
  const { stores, services } = input;
  const item = stores.notes.take_deleted_item(trash_id);
  if (!item) {
    return;
  }

  const result = await services.note.restore_deleted_item(item);
  if (result.status === "skipped") {
    return;
  }
  if (result.status === "failed") {
    stores.notes.push_deleted_item(item);
    toast.error(`Could not restore ${item.label}`, {
      description: result.error,
    });
    return;
  }

  clear_folder_filetree_state(input, parent_folder_path(item.path));
  if (item.closed_tabs && stores.tab.restore_closed_tabs(item.closed_tabs)) {
    await open_active_tab_note(input);
  }
  toast.success(`Restored ${item.label}`);
}
