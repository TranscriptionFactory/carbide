import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import {
  follow_moves,
  type PathMove,
} from "$lib/features/assistant/domain/follow_moves";
import type { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import type { ProposalId } from "$lib/features/assistant/types/proposal";
import type { VaultId } from "$lib/shared/types/ids";

// Only proposals in review follow. A finished one is the record of a write, and
// Revert finds the text of the note in the checkpoint by its old path.
export function follow_moves_in_review(
  proposals: Pick<AssistantProposalStore, "update_reviewable">,
  moves: readonly PathMove[],
  only_ids?: readonly ProposalId[],
): void {
  proposals.update_reviewable((proposal) =>
    only_ids && !only_ids.includes(proposal.id)
      ? proposal
      : follow_moves(proposal, moves),
  );
}

// A move can end after the user opened another vault. The store then holds the
// proposals of that vault, where the same path is a different note.
export function follow_moved_proposals(
  { stores }: Pick<ActionRegistrationInput, "stores">,
  vault_id: VaultId | undefined,
  moves: readonly PathMove[],
  only_ids?: readonly ProposalId[],
): void {
  if (stores.vault.vault?.id !== vault_id) return;
  follow_moves_in_review(stores.assistant_proposals, moves, only_ids);
}
