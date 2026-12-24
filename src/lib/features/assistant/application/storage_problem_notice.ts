import { toast } from "$lib/shared/ui/toast";
import { error_message } from "$lib/shared/utils/error_message";
import {
  DamagedFileError,
  type StorageProblemNotice,
} from "$lib/features/assistant/types/storage_problem";

// The refusal text of write_vault_file in src-tauri notes/service.rs. A vault
// in Browse mode never keeps assistant files, so a refused save is no failure.
const BROWSE_MODE_REFUSAL = /in browse mode/;

// One notice for each vault until the storage works again: each save after the
// first failure fails for the same cause.
export function create_storage_problem_notice(
  subject: string,
): StorageProblemNotice {
  const told = new Set<string>();

  return {
    failed(action, vault_id, error) {
      if (error instanceof DamagedFileError) {
        toast.warning(
          error.is_partial
            ? `Some of your ${subject} could not be read`
            : `Your ${subject} could not be read`,
          {
            description: `The file was damaged. A copy is at ${error.copy_path}.`,
          },
        );
        return;
      }
      const reason = error_message(error);
      if (action === "save" && BROWSE_MODE_REFUSAL.test(reason)) return;
      const key = `${action}:${vault_id}`;
      if (told.has(key)) return;
      told.add(key);
      toast.error(
        action === "read"
          ? `Your ${subject} could not be read`
          : `Your ${subject} are not saved`,
        {
          description:
            action === "read"
              ? `The file was not changed. ${reason}`
              : `The latest changes are lost if you close Carbide now. ${reason}`,
        },
      );
    },

    recovered(action, vault_id) {
      told.delete(`${action}:${vault_id}`);
    },
  };
}
