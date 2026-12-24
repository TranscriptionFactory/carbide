<script lang="ts">
  import Inbox from "@lucide/svelte/icons/inbox";
  import { Button } from "$lib/components/ui/button";
  import EmptyMessage from "$lib/components/ui/empty_message.svelte";
  import AssistantProposalCard from "./assistant_proposal_card.svelte";
  import AssistantTurnHistory from "./assistant_turn_history.svelte";
  import type {
    Proposal,
    ProposalHunkId,
    ProposalId,
  } from "$lib/features/assistant/types/proposal";
  import type { RunId } from "$lib/features/assistant/types/run";
  import { KIND_GLYPHS } from "$lib/features/assistant/domain/kind_glyphs";
  import { group_proposals_by_day } from "$lib/features/assistant/domain/proposal_day_groups";
  import {
    describe_unattended_run,
    describe_unattended_trigger,
  } from "$lib/features/assistant/domain/unattended_summary";
  import type { UnattendedRunSummary } from "$lib/features/assistant/types/unattended";
  import type { AssistantSessionSummary } from "$lib/features/assistant/types/session";

  interface Props {
    proposals: Proposal[];
    // Applied and reverted proposals, kept apart from the pending queue so
    // the review list and its empty state keep meaning "pending".
    applied_history: Proposal[];
    session_summaries: AssistantSessionSummary[];
    // Summaries for runs nobody watched. Absent for a run from a previous app
    // session, whose proposals still render from their own trigger.
    unattended_summaries?: UnattendedRunSummary[];
    on_accept_proposal: (id: ProposalId) => void;
    on_accept_all_pending: (ids: ProposalId[]) => void;
    on_reject_proposal: (id: ProposalId) => void;
    on_toggle_hunk: (
      id: ProposalId,
      hunk_id: ProposalHunkId,
      selected: boolean,
    ) => void;
    on_revert_turn: (turn_id: RunId, confirmed: boolean) => void;
    on_revert_session: (session_id: string, confirmed: boolean) => void;
    now?: () => number;
  }

  let {
    proposals,
    applied_history,
    session_summaries,
    unattended_summaries,
    on_accept_proposal,
    on_accept_all_pending,
    on_reject_proposal,
    on_toggle_hunk,
    on_revert_turn,
    on_revert_session,
    now = () => Date.now(),
  }: Props = $props();

  const session_by_id = $derived(
    new Map(session_summaries.map((session) => [session.id, session])),
  );

  // Day OUTER (Today/Yesterday/absolute), provenance INNER (mockup §3).
  // Ordering lives in the domain: hydration makes the store's insertion
  // order an artifact of file order.
  const day_groups = $derived(group_proposals_by_day(proposals, now()));
  const pending = $derived(
    proposals.filter((proposal) => proposal.status === "pending"),
  );
  const acceptable = $derived(
    pending.filter((proposal) => proposal.hunks.some((hunk) => hunk.selected)),
  );
  const accept_pending_label = $derived.by(() => {
    const hunks = pending.flatMap((proposal) => proposal.hunks);
    const selected = hunks.filter((hunk) => hunk.selected).length;
    return selected === 0 || selected === hunks.length
      ? "Accept all pending"
      : `Accept ${String(selected)} of ${String(hunks.length)} pending hunks`;
  });
  const unattended_summary_by_run = $derived(
    new Map((unattended_summaries ?? []).map((s) => [s.run_id, s])),
  );
</script>

<div class="flex flex-col gap-4 p-4" data-testid="assistant-proposals-tab">
  <div class="flex items-center justify-between">
    <h1 class="text-sm font-semibold">Proposals</h1>
    {#if pending.length > 0}
      <Button
        variant="outline"
        size="xs"
        data-testid="assistant-proposals-accept-all-pending"
        disabled={acceptable.length === 0}
        onclick={() =>
          on_accept_all_pending(acceptable.map((proposal) => proposal.id))}
      >
        {accept_pending_label}
      </Button>
    {/if}
  </div>

  {#if proposals.length === 0}
    <EmptyMessage
      icon={Inbox}
      text="No pending proposals"
      hint="AI-drafted note edits will appear here for review before they apply."
    />
  {:else}
    {#each day_groups as day (day.key)}
      <div
        class="flex flex-col gap-3"
        data-testid="assistant-proposal-day-group"
      >
        <h2
          class="text-xs font-medium text-muted-foreground"
          data-testid="assistant-proposal-day-label"
        >
          {day.label}
        </h2>
        {#each day.groups as group (group.session_id)}
          {@const session = session_by_id.get(group.session_id) ?? null}
          {@const summary = unattended_summary_by_run.get(group.session_id)}
          <div
            class="flex flex-col gap-2"
            data-testid="assistant-proposal-group"
          >
            <p
              class="text-xs text-muted-foreground"
              data-testid="assistant-proposal-group-provenance"
            >
              {#if group.trigger}
                Unattended · {summary
                  ? describe_unattended_run(summary)
                  : describe_unattended_trigger(group.trigger)}
              {:else}
                from {session
                  ? `${KIND_GLYPHS[session.kind]} ${session.title}`
                  : group.session_id}
              {/if}
            </p>
            {#each group.proposals as proposal (proposal.id)}
              <AssistantProposalCard
                {proposal}
                on_accept_all={on_accept_proposal}
                on_reject={on_reject_proposal}
                {on_toggle_hunk}
              />
            {/each}
          </div>
        {/each}
      </div>
    {/each}
  {/if}

  <AssistantTurnHistory
    proposals={applied_history}
    {session_summaries}
    {on_revert_turn}
    {on_revert_session}
  />
</div>
