import type {
  OperationConflict,
  ProposalMutation,
} from "$lib/features/assistant/types/edit_operation";
import {
  is_reviewable,
  proposal_path,
  to_proposal_summary,
  type Proposal,
  type ProposalHunkId,
  type ProposalId,
  type ProposalStaleReason,
  type ProposalStatus,
  type ProposalSummary,
} from "$lib/features/assistant/types/proposal";
import { is_path_same_or_descendant } from "$lib/shared/utils/path";

function without_stale_cause(proposal: Proposal): Proposal {
  const next = { ...proposal };
  delete next.conflict;
  delete next.stale_reason;
  return next;
}

// I5: the one proposal queue. Reviewable proposals persist per vault (I8 as
// amended 2026-08-03 — agent-turn rollback makes a pending proposal the only
// copy of the turn's work); terminal statuses are never written, so
// applied/rejected/reverted entries cannot resurrect across a restart. The store
// itself stays synchronous and hydrate-shaped; the sync reactor owns both
// load and save.
export class AssistantProposalStore {
  proposals = $state<Proposal[]>([]);

  // No injectable clock, deliberately (D2-3). `add`/`add_many` take fully
  // formed Proposals whose `created_at` the producer supplies, so nothing here
  // would ever call it — this store is `hydrate`-shaped, not `create`-shaped.
  // Shipping a constructor param with no consumer is the `detached_ids`
  // mistake from W0; the producer owns its own clock.

  get summaries(): ProposalSummary[] {
    return this.proposals.map(to_proposal_summary);
  }

  // Cached: read reactively by the status bar, chat panel and sync reactor,
  // which would each re-filter per read through a plain getter.
  readonly reviewable: Proposal[] = $derived(
    this.proposals.filter(is_reviewable),
  );

  readonly pending: Proposal[] = $derived(
    this.proposals.filter((proposal) => proposal.status === "pending"),
  );

  // What a turn revert can act on or has acted on. In-memory only: terminal
  // statuses are never persisted, so this is empty after a restart.
  readonly applied_history: Proposal[] = $derived(
    this.proposals.filter(
      (proposal) =>
        proposal.status === "applied" || proposal.status === "reverted",
    ),
  );

  get(id: ProposalId): Proposal | null {
    return this.proposals.find((proposal) => proposal.id === id) ?? null;
  }

  by_note(note_path: string): Proposal[] {
    return this.proposals.filter(
      (proposal) =>
        proposal.target.kind === "note" &&
        proposal.target.note_path === note_path,
    );
  }

  // The review center's provenance grouping (mockup §3).
  by_session(session_id: string): Proposal[] {
    return this.proposals.filter(
      (proposal) => proposal.origin.session_id === session_id,
    );
  }

  // Wholesale replacement on vault open/switch. created_at survives verbatim
  // — re-stamping on load would collapse the review centre's day grouping.
  hydrate(proposals: Proposal[]): void {
    this.proposals = proposals;
  }

  // No dedup by id — a producer always hands fresh ids, and this store
  // preserves them verbatim rather than reconciling (hydrate-shaped, not
  // create-shaped: see the constructor comment).
  add(proposal: Proposal): void {
    this.proposals = [...this.proposals, proposal];
  }

  // An agent turn produces a whole batch at once (R7); adding them one at a
  // time would let the review center render a half-arrived turn.
  add_many(proposals: Proposal[]): void {
    if (proposals.length === 0) return;
    this.proposals = [...this.proposals, ...proposals];
  }

  // Raw setter, no transition validation — the apply service owns which
  // transitions are meaningful.
  set_status(id: ProposalId, status: ProposalStatus): void {
    this.patch(id, (proposal) => ({
      ...without_stale_cause(proposal),
      status,
    }));
  }

  set_conflict(id: ProposalId, conflict: OperationConflict): void {
    this.patch(id, (proposal) => ({
      ...without_stale_cause(proposal),
      conflict,
      status: "stale",
    }));
  }

  set_stale(id: ProposalId, stale_reason: ProposalStaleReason): void {
    this.patch(id, (proposal) => ({
      ...without_stale_cause(proposal),
      stale_reason,
      status: "stale",
    }));
  }

  set_mutations(id: ProposalId, mutations: ProposalMutation[]): void {
    this.patch(id, (proposal) => ({ ...proposal, mutations }));
  }

  set_hunk_selected(
    id: ProposalId,
    hunk_id: ProposalHunkId,
    selected: boolean,
  ): void {
    this.patch(id, (proposal) => {
      if (!is_reviewable(proposal)) return null;
      const hunk_index = proposal.hunks.findIndex(
        (hunk) => hunk.id === hunk_id,
      );
      const target = proposal.hunks[hunk_index];
      if (!target) return null;

      const hunks = [...proposal.hunks];
      hunks[hunk_index] = { ...target, selected };
      return { ...proposal, hunks };
    });
  }

  set_all_hunks_selected(id: ProposalId, selected: boolean): void {
    this.patch(id, (proposal) => {
      if (!is_reviewable(proposal)) return null;
      return {
        ...proposal,
        hunks: proposal.hunks.map((hunk) => ({ ...hunk, selected })),
      };
    });
  }

  // Null removes the proposal. The array changes only when a proposal does.
  update_reviewable(transform: (proposal: Proposal) => Proposal | null): void {
    const next = this.proposals.flatMap((proposal) =>
      is_reviewable(proposal) ? (transform(proposal) ?? []) : [proposal],
    );
    const is_changed =
      next.length !== this.proposals.length ||
      next.some((proposal, index) => proposal !== this.proposals[index]);
    if (is_changed) this.proposals = next;
  }

  // The reviewable proposals of a note, or of each note in a folder.
  ids_under(path: string): ProposalId[] {
    return this.reviewable
      .filter((proposal) =>
        is_path_same_or_descendant(proposal_path(proposal.target), path),
      )
      .map((proposal) => proposal.id);
  }

  remove(id: ProposalId): void {
    this.proposals = this.proposals.filter((proposal) => proposal.id !== id);
  }

  clear(): void {
    this.proposals = [];
  }

  // A transform returning null means "no change" (unknown id, or a
  // selection edit on a proposal no longer in review) and must not touch the array.
  private patch(
    id: ProposalId,
    transform: (proposal: Proposal) => Proposal | null,
  ): void {
    const index = this.proposals.findIndex((proposal) => proposal.id === id);
    const current = this.proposals[index];
    if (!current) return;

    const next = transform(current);
    if (!next) return;

    const proposals = [...this.proposals];
    proposals[index] = next;
    this.proposals = proposals;
  }
}
