<script lang="ts">
  import { ChevronDown, ChevronRight } from "@lucide/svelte";
  import { Button } from "$lib/components/ui/button";
  import AssistantProposalHunk from "./assistant_proposal_hunk.svelte";
  import {
    proposal_path,
    type Proposal,
    type ProposalHunkId,
    type ProposalId,
  } from "$lib/features/assistant/types/proposal";
  import { describe_conflict } from "$lib/features/assistant/domain/describe_conflict";
  import { describe_stale_proposal } from "$lib/features/assistant/domain/describe_stale_proposal";

  interface Props {
    proposal: Proposal;
    on_accept_all: (id: ProposalId) => void;
    on_reject: (id: ProposalId) => void;
    on_toggle_hunk: (
      id: ProposalId,
      hunk_id: ProposalHunkId,
      selected: boolean,
    ) => void;
    on_open_path?: ((path: string) => void) | undefined;
    // The review center starts folded: it is a list of proposals, and each diff
    // at once would bury the provenance groups that it exists to show.
    starts_open?: boolean;
  }

  let {
    proposal,
    on_accept_all,
    on_reject,
    on_toggle_hunk,
    on_open_path = undefined,
    starts_open = false,
  }: Props = $props();

  let user_expanded = $state<boolean | null>(null);
  const expanded = $derived(user_expanded ?? starts_open);
  const path = $derived(proposal_path(proposal.target));

  const is_stale = $derived(proposal.status === "stale");
  const selected_count = $derived(
    proposal.hunks.filter((hunk) => hunk.selected).length,
  );
  const accept_label = $derived.by(() => {
    if (is_stale) return "Try again";
    const total = proposal.hunks.length;
    return selected_count === 0 || selected_count === total
      ? "Accept all"
      : `Accept ${String(selected_count)} of ${String(total)}`;
  });
</script>

<div
  class="rounded-md border p-3"
  data-testid="assistant-proposal-card"
  data-proposal-id={proposal.id}
>
  <div class="flex flex-wrap items-center gap-2 text-xs">
    <span
      class="rounded bg-accent px-1.5 py-0.5 font-medium text-accent-foreground"
      >Proposal</span
    >
    {#if is_stale}
      <span
        class="rounded bg-muted px-1.5 py-0.5 font-medium text-muted-foreground"
        data-testid="assistant-proposal-stale">Out of date</span
      >
    {/if}
    <span data-testid="assistant-proposal-note-path"
      >{#if on_open_path}<button
          type="button"
          class="rounded text-left text-primary hover:underline"
          data-testid="assistant-proposal-open"
          onclick={() => on_open_path(path)}>{path}</button
        >{:else}{path}{/if} · {proposal.hunks.length}
      {proposal.hunks.length === 1 ? "hunk" : "hunks"}</span
    >
    <span
      class="text-muted-foreground"
      data-testid="assistant-proposal-selected"
      >{selected_count} of {proposal.hunks.length} selected</span
    >
  </div>

  {#if proposal.conversion === "best_effort"}
    <p class="mt-2 text-xs text-muted-foreground">
      Best-effort conversion from agent file writes. Review carefully.
    </p>
  {/if}
  {#if proposal.conflict}
    <p class="mt-2 text-xs text-destructive">
      {describe_conflict(proposal)}
    </p>
  {:else if is_stale}
    <p
      class="mt-2 text-xs text-muted-foreground"
      data-testid="assistant-proposal-stale-reason"
    >
      {describe_stale_proposal(proposal)}
    </p>
  {/if}

  <button
    type="button"
    class="mt-2 flex w-full items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
    data-testid="assistant-proposal-review-hunks"
    aria-expanded={expanded}
    onclick={() => (user_expanded = !expanded)}
  >
    {#if expanded}
      <ChevronDown class="size-3.5 shrink-0" />
    {:else}
      <ChevronRight class="size-3.5 shrink-0" />
    {/if}
    Review hunks
  </button>

  {#if expanded}
    <div
      class="mt-1 flex flex-col divide-y"
      data-testid="assistant-proposal-diff"
    >
      {#each proposal.hunks as hunk (hunk.id)}
        <AssistantProposalHunk
          {hunk}
          on_toggle={(selected) =>
            on_toggle_hunk(proposal.id, hunk.id, selected)}
        />
      {/each}
    </div>
  {/if}

  <div class="mt-3 flex items-center gap-2">
    <Button
      size="xs"
      data-testid="assistant-proposal-accept-all"
      disabled={selected_count === 0}
      onclick={() => on_accept_all(proposal.id)}
    >
      {accept_label}
    </Button>
    <Button
      variant="ghost"
      size="xs"
      class="text-muted-foreground hover:text-destructive"
      data-testid="assistant-proposal-reject"
      onclick={() => on_reject(proposal.id)}
    >
      Reject
    </Button>
  </div>
</div>
