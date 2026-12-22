import type {
  EditOperation,
  OperationConflict,
  ProposalMutation,
} from "$lib/features/assistant/types/edit_operation";
// C2 contracts — frozen for the cycle (E1). A lane needing a change files it
// to the orchestrator instead of editing.
//
// I5: every AI note-mutation flows through the proposal store behind a
// checkpoint. Inline decorations, panel diffs and the review center are three
// renderings of this one queue (mockup §3), never three apply paths.
//
// I8/R4 (amended 2026-08-03): PENDING and STALE proposals persist per vault;
// terminal statuses (applied/rejected/reverted) are never written. The original in-memory
// ruling predated R7's agent-turn rollback, which rolls the notes back to the
// checkpoint and leaves the pending proposal as the ONLY copy of the turn's
// work — a restart that clears the queue now loses work, not just review
// state. Staleness remains checked at apply (R4), so a note edited while the
// app was closed resolves stale rather than mis-applying.

import type { RunId } from "$lib/features/assistant/types/run";
import type { UnattendedTrigger } from "$lib/features/assistant/types/unattended";

export type ProposalId = string;
export type ProposalHunkId = string;

// Opaque marker for "the note content this proposal was computed against"
// (R4). No note revision concept exists anywhere in the tree today — verified
// at C2 contract time — so this cycle introduces one, deliberately as a value
// derived from content rather than from mtime: an editor that rewrites a note
// to identical bytes must NOT invalidate a pending proposal.
export type NoteRevision = string;

export type ProposalLineKind = "context" | "add" | "del";

export type ProposalLine = {
  kind: ProposalLineKind;
  content: string;
  old_line: number | null;
  new_line: number | null;
};

// Mirrors GitDiffHunk's *shape* so an agent turn's end-of-turn diff maps
// across structurally (AU-032b). The line-kind values deliberately do NOT
// match git's ("add"/"del" here vs "addition"/"deletion" there): these types
// are defined natively so the assistant slice carries no dependency on the git
// feature's vocabulary, and the producer pays a one-line remap for that.
// `selected` is review state, not diff state: the review center toggles it per
// hunk and apply honours it.
export type ProposalHunk = {
  id: ProposalHunkId;
  header: string;
  lines: ProposalLine[];
  selected: boolean;
};

// Provenance — the mockup's "from ▤ this session" chip and the review
// center's grouping key. A proposal always knows which session produced it;
// `run_id` is null for proposals not born of a kernel run (e.g. ambient
// producers in C3).
export type ProposalOrigin = {
  session_id: string;
  run_id: RunId | null;
  // The checkpoint commit the producing turn anchored to — the state a turn
  // revert restores its notes to. Optional rather than nullable-required
  // because producers outside the agent turn (ambient, inline edits) have no
  // anchor and predate the field; absent reads as null, and a turn without one
  // cannot be reverted.
  anchor?: string | null;
  // Captured before the checkpoint: an earlier turn applied later is not in it.
  anchor_applied_ids?: ProposalId[];
  // Present only for a run nobody was watching. Absent means the proposal came
  // from an interactive surface, which is what the review center groups by
  // session instead.
  trigger?: UnattendedTrigger;
};

// `stale` means the note moved under the proposal and the hunks can no longer be
// trusted to apply where they were computed. The draft stays reviewable until
// the user rejects it, and a retry repeats the full check. Staleness is checked AT APPLY (R4), not
// polled — a proposal may sit `pending` over a note that has already drifted.
// `reverted` is where an applied proposal lands after a turn revert restored
// its note to the turn's anchor; like the other terminal statuses it is never
// persisted.
export type ProposalStatus =
  | "pending"
  | "applied"
  | "rejected"
  | "stale"
  | "reverted";

// Absent on a stale proposal whose `conflict` names the cause.
export type ProposalStaleReason = "changed" | "missing" | "unsaved";

// The discriminated write target. A note proposal applies to a vault note on
// disk; a document proposal stages into an open document buffer (the tab is
// the write path, save is the disk write). Discriminated here rather than
// inferred from the path so the apply service can never route a document
// through the note port by accident.
export type ProposalTarget =
  | { kind: "note"; note_path: string }
  | { kind: "document"; file_path: string };

export function proposal_path(target: ProposalTarget): string {
  return target.kind === "note" ? target.note_path : target.file_path;
}

export type Proposal = {
  id: ProposalId;
  target: ProposalTarget;
  base_revision: NoteRevision;
  base_content?: string;
  operations?: EditOperation[];
  conversion?: "native" | "best_effort";
  conflict?: OperationConflict;
  stale_reason?: ProposalStaleReason;
  mutations?: ProposalMutation[];
  hunks: ProposalHunk[];
  origin: ProposalOrigin;
  status: ProposalStatus;
  created_at: number;
};

export function is_reviewable(proposal: Proposal): boolean {
  return proposal.status === "pending" || proposal.status === "stale";
}

export type ProposalSummary = {
  id: ProposalId;
  target: ProposalTarget;
  hunk_count: number;
  selected_hunk_count: number;
  status: ProposalStatus;
};

export function to_proposal_summary(proposal: Proposal): ProposalSummary {
  return {
    id: proposal.id,
    target: proposal.target,
    hunk_count: proposal.hunks.length,
    selected_hunk_count: proposal.hunks.filter((hunk) => hunk.selected).length,
    status: proposal.status,
  };
}

export const PROPOSAL_MUTATION_OP = "assistant.proposal_mutation";

export function proposal_mutation_paths(proposal: Proposal): string[] {
  return (
    proposal.mutations?.map((mutation) => mutation.path) ?? [
      proposal_path(proposal.target),
    ]
  );
}
