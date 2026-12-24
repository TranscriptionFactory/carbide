import { APP_DIR } from "$lib/shared/constants/special_folders";
import {
  copy_aside,
  create_vault_queue,
  read_json_or_set_aside,
  to_json,
  write_text,
} from "$lib/features/assistant/adapters/vault_json";
import {
  is_stored_proposals,
  join_stored,
  to_stored,
  type StoredProposals,
} from "$lib/features/assistant/domain/proposal_storage";
import type {
  ProposalPersistencePort,
  ProposalSaveOutcome,
} from "$lib/features/assistant/ports";
import { DamagedFileError } from "$lib/features/assistant/types/storage_problem";

// One file per vault — proposal ids contain `:`/`/`/`#`, so the session
// adapter's SAFE_ID per-file scheme cannot hold them. No legacy path: this
// file has no predecessor.
const PROPOSALS_PATH = `${APP_DIR}/assistant/proposals.json`;

function read_file(vault_id: string): Promise<StoredProposals | null> {
  return read_json_or_set_aside(
    vault_id,
    PROPOSALS_PATH,
    is_stored_proposals,
    to_stored([], 0),
  );
}

export function create_assistant_proposal_persistence_tauri_adapter(): ProposalPersistencePort {
  const in_order = create_vault_queue();
  // The vaults whose last load found no file. A drive that is not mounted looks
  // the same, so the file can appear later with proposals that nobody has read.
  const without_file = new Set<string>();

  async function save_without_file(
    vault_id: string,
    stored: unknown,
    content: string,
  ): Promise<ProposalSaveOutcome> {
    try {
      await write_text(vault_id, PROPOSALS_PATH, content, {
        create_only: true,
      });
    } catch {
      const found = await read_found_file(vault_id, content);
      if (found) {
        const joined = to_json(join_stored(stored, found));
        await write_text(vault_id, PROPOSALS_PATH, joined);
        return "joined";
      }
      // Some file systems, for example exFAT, refuse each create-only write.
      await write_text(vault_id, PROPOSALS_PATH, content);
    }
    without_file.delete(vault_id);
    return "saved";
  }

  // An empty file is in the place of a damaged one, so the content is written
  // before the damage is reported.
  async function read_found_file(vault_id: string, content: string) {
    try {
      return await read_file(vault_id);
    } catch (err) {
      if (err instanceof DamagedFileError) {
        await write_text(vault_id, PROPOSALS_PATH, content);
        without_file.delete(vault_id);
      }
      throw err;
    }
  }

  return {
    load_proposals(vault_id: string): Promise<unknown> {
      return in_order(vault_id, async () => {
        const stored = await read_file(vault_id);
        if (stored) without_file.delete(vault_id);
        else without_file.add(vault_id);
        return stored;
      });
    },

    async save_proposals(
      vault_id: string,
      stored: unknown,
    ): Promise<ProposalSaveOutcome> {
      const content = to_json(stored);
      return in_order(vault_id, async () => {
        if (without_file.has(vault_id)) {
          return save_without_file(vault_id, stored, content);
        }
        await write_text(vault_id, PROPOSALS_PATH, content);
        return "saved";
      });
    },

    async set_aside_proposals(
      vault_id: string,
      remaining: unknown,
    ): Promise<never> {
      return in_order(vault_id, async () => {
        const copy_path = await copy_aside(vault_id, PROPOSALS_PATH);
        await write_text(vault_id, PROPOSALS_PATH, to_json(remaining));
        throw new DamagedFileError(PROPOSALS_PATH, copy_path, {
          is_partial: true,
        });
      });
    },
  };
}
