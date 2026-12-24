import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import {
  is_note_missing,
  lose_note,
  return_with_note,
  settle_after_moves,
  type PathMove,
} from "$lib/features/assistant/domain/follow_moves";
import type { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import type { ProposalId } from "$lib/features/assistant/types/proposal";
import type { VaultId } from "$lib/shared/types/ids";

export type ChatId = string;

export type OnPathsMoved = (
  moves: readonly PathMove[],
  chat_ids?: readonly ChatId[],
) => void;

// What named the old path at the time of a delete. A path can hold a newer note
// by the time of the Undo, and what names that note stays.
export type PathFollowers = {
  proposal_ids: readonly ProposalId[];
  chat_ids: readonly ChatId[];
};

// Only proposals in review follow. A finished one is the record of a write, and
// Revert finds the text of the note in the checkpoint by its old path.
export function follow_moves_in_review(
  proposals: Pick<AssistantProposalStore, "update_reviewable">,
  moves: readonly PathMove[],
  on_paths_moved?: OnPathsMoved,
  only?: PathFollowers,
): void {
  const only_ids = only?.proposal_ids;
  proposals.update_reviewable((proposal) => {
    if (only_ids) {
      return only_ids.includes(proposal.id)
        ? return_with_note(proposal, moves)
        : proposal;
    }
    return settle_after_moves(proposal, moves);
  });
  if (moves.length > 0) on_paths_moved?.(moves, only?.chat_ids);
}

// A missing proposal belongs to an earlier note of the same path, so the Undo of
// a later delete does not bring it back.
export function live_proposals_under(
  proposals: Pick<AssistantProposalStore, "ids_under" | "get">,
  path: string,
): ProposalId[] {
  return proposals.ids_under(path).filter((id) => {
    const proposal = proposals.get(id);
    return proposal !== null && !is_note_missing(proposal);
  });
}

export function lose_deleted_notes(
  proposals: Pick<AssistantProposalStore, "update_reviewable">,
  ids: readonly ProposalId[],
): void {
  proposals.update_reviewable((proposal) =>
    ids.includes(proposal.id) ? lose_note(proposal) : proposal,
  );
}

// A move can end after the user opened another vault. The stores then hold the
// proposals and chats of that vault, where the same path is a different note.
export function follow_moved_paths(
  {
    stores,
    on_paths_moved,
    on_files_moved,
  }: Pick<
    ActionRegistrationInput,
    "stores" | "on_paths_moved" | "on_files_moved"
  >,
  vault_id: VaultId | undefined,
  moves: readonly PathMove[],
  only?: PathFollowers,
): void {
  if (stores.vault.vault?.id !== vault_id) return;
  follow_moves_in_review(
    stores.assistant_proposals,
    moves,
    on_paths_moved,
    only,
  );
  if (!only && moves.length > 0) on_files_moved?.(moves);
}
