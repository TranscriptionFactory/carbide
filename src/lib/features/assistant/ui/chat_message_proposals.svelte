<script lang="ts">
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import AssistantProposalCard from "$lib/features/assistant/ui/assistant_proposal_card.svelte";
  import {
    is_reviewable,
    proposal_path,
    type Proposal,
    type ProposalStatus,
  } from "$lib/features/assistant/types/proposal";

  // A turn can change many notes. The rest are one click away in the review.
  const CARD_LIMIT = 5;
  const OPEN_DIFF_LIMIT = 3;

  const DECIDED_TEXT: Partial<Record<ProposalStatus, string>> = {
    applied: "Accepted",
    rejected: "Rejected",
    reverted: "Reverted",
  };

  interface Props {
    proposals: Proposal[];
    on_open_path: (path: string) => void;
  }

  let { proposals, on_open_path }: Props = $props();

  const { action_registry } = use_app_context();

  const open = $derived(proposals.filter(is_reviewable));
  const decided = $derived(
    proposals.filter((proposal) => !is_reviewable(proposal)),
  );
</script>

<div
  class="flex flex-col gap-1.5 border-t pt-2"
  data-testid="chat-message-proposals"
>
  <span class="text-xs font-medium text-muted-foreground">Proposed changes</span
  >
  {#each open.slice(0, CARD_LIMIT) as proposal (proposal.id)}
    <AssistantProposalCard
      {proposal}
      starts_open={proposal.hunks.length <= OPEN_DIFF_LIMIT}
      on_open_path={proposal.target.kind === "note" ? on_open_path : undefined}
      on_accept_all={(id) =>
        void action_registry.execute(ACTION_IDS.assistant_accept_proposal, id)}
      on_reject={(id) =>
        void action_registry.execute(ACTION_IDS.assistant_reject_proposal, id)}
      on_toggle_hunk={(id, hunk_id, selected) =>
        void action_registry.execute(
          ACTION_IDS.assistant_set_proposal_hunk_selected,
          id,
          hunk_id,
          selected,
        )}
    />
  {/each}
  {#if open.length > 0}
    <button
      type="button"
      class="self-start rounded px-1 py-1 text-xs text-primary hover:bg-accent"
      data-testid="chat-message-review-proposals"
      onclick={() =>
        void action_registry.execute(ACTION_IDS.assistant_open_proposals)}
    >
      {open.length > CARD_LIMIT
        ? `Review all ${String(open.length)} proposals →`
        : "Review proposals →"}
    </button>
  {/if}
  {#each decided as proposal (proposal.id)}
    <span
      class="truncate px-1 text-xs text-muted-foreground"
      data-testid="chat-message-proposal-decided"
      >{DECIDED_TEXT[proposal.status]} · {proposal_path(proposal.target)}</span
    >
  {/each}
</div>
