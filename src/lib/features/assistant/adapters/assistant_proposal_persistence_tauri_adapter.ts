import { APP_DIR } from "$lib/shared/constants/special_folders";
import {
  create_vault_queue,
  read_json_or_set_aside,
  to_json,
  write_text,
} from "$lib/features/assistant/adapters/vault_json";
import {
  is_stored_proposals,
  to_stored,
} from "$lib/features/assistant/domain/proposal_storage";
import type { ProposalPersistencePort } from "$lib/features/assistant/ports";

// One file per vault — proposal ids contain `:`/`/`/`#`, so the session
// adapter's SAFE_ID per-file scheme cannot hold them. No legacy path: this
// file has no predecessor.
const PROPOSALS_PATH = `${APP_DIR}/assistant/proposals.json`;

export function create_assistant_proposal_persistence_tauri_adapter(): ProposalPersistencePort {
  const in_order = create_vault_queue();

  return {
    load_proposals(vault_id: string): Promise<unknown> {
      return in_order(vault_id, () =>
        read_json_or_set_aside(
          vault_id,
          PROPOSALS_PATH,
          is_stored_proposals,
          to_stored([], 0),
        ),
      );
    },

    async save_proposals(vault_id: string, stored: unknown): Promise<void> {
      const content = to_json(stored);
      await in_order(vault_id, () =>
        write_text(vault_id, PROPOSALS_PATH, content),
      );
    },
  };
}
