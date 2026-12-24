import {
  refresh_frontmatter_hunks,
  validate_edit_operations,
} from "$lib/features/assistant/domain/edit_operations";
import {
  is_reviewable,
  type Proposal,
  type ProposalTarget,
} from "$lib/features/assistant/types/proposal";

// Persisted format for the review queue, pending and stale (I8 as amended
// 2026-08-03). One file per vault: proposal ids contain `:`/`/`/`#`
// (agent-turn ids embed run id, timestamp and note path), so the session
// adapter's SAFE_ID per-file scheme cannot hold them.
export const PROPOSAL_STORAGE_VERSION = 1;

// Reviewable-only is self-limiting in practice; the cap is a backstop against a
// runaway producer. Pending before stale, then newest first, enforced on write AND read so a file from
// a version without the cap cannot flood the store.
export const PROPOSAL_STORAGE_CAP = 500;

export type StoredProposals = {
  version: number;
  saved_at: number;
  proposals: unknown[];
};

export function to_stored(
  proposals: readonly Proposal[],
  saved_at: number,
): StoredProposals {
  const reviewable = proposals
    .filter(is_reviewable)
    .sort(
      (a, b) =>
        Number(a.status === "stale") - Number(b.status === "stale") ||
        b.created_at - a.created_at,
    )
    .slice(0, PROPOSAL_STORAGE_CAP);
  return {
    version: PROPOSAL_STORAGE_VERSION,
    saved_at,
    proposals: reviewable,
  };
}

export function is_stored_proposals(raw: unknown): raw is StoredProposals {
  return (
    is_record(raw) &&
    typeof raw.version === "number" &&
    raw.version >= 1 &&
    Array.isArray(raw.proposals)
  );
}

// Non-throwing by contract: a corrupt file degrades to an empty queue, and a
// single invalid entry drops alone rather than taking the file with it.
// version > 1 is still read — refusing would let a downgrade destroy the
// queue — and unknown fields written by a newer version survive the
// round-trip because entries are validated in place, never rebuilt.
export function parse_stored(raw: unknown): Proposal[] {
  return read_stored(raw).proposals;
}

// `has_invalid` tells the caller that a save of `proposals` removes an entry
// that can hold work of the user.
export function read_stored(raw: unknown): {
  proposals: Proposal[];
  has_invalid: boolean;
} {
  const proposals: Proposal[] = [];
  let has_invalid = false;
  if (!is_stored_proposals(raw)) return { proposals, has_invalid };

  for (const entry of raw.proposals) {
    const proposal = parse_entry(entry);
    if (proposal) proposals.push(proposal);
    else if (!is_finished(entry)) has_invalid = true;
    if (proposals.length === PROPOSAL_STORAGE_CAP) break;
  }
  return { proposals, has_invalid };
}

// The entries of `stored` win: they are newer than the file.
export function join_stored(
  stored: unknown,
  found: StoredProposals,
): StoredProposals {
  const own = is_stored_proposals(stored) ? stored.proposals : [];
  const own_ids = new Set(own.map(entry_id));
  return {
    ...found,
    proposals: [
      ...own,
      ...found.proposals.filter((entry) => !own_ids.has(entry_id(entry))),
    ],
  };
}

function entry_id(entry: unknown): unknown {
  return is_record(entry) ? entry.id : entry;
}

const FINISHED_STATUSES = new Set<unknown>(["applied", "rejected", "reverted"]);

function is_finished(entry: unknown): boolean {
  return is_record(entry) && FINISHED_STATUSES.has(entry.status);
}

function parse_entry(raw: unknown): Proposal | null {
  if (!is_record(raw)) return null;
  // Terminal statuses are never written; a file that carries one anyway
  // (hand-edited, or a future format change) must not resurrect it.
  if (raw.status !== "pending" && raw.status !== "stale") return null;
  if (raw.mutations !== undefined) return null;
  if (raw.conflict !== undefined && !valid_conflict(raw.conflict)) return null;
  if (typeof raw.id !== "string" || raw.id.length === 0) return null;
  if (typeof raw.base_revision !== "string") return null;
  if (typeof raw.created_at !== "number") return null;
  if (!parse_target(raw.target)) return null;
  if (!is_record(raw.origin)) return null;
  if (typeof raw.origin.session_id !== "string") return null;
  const run_id = raw.origin.run_id ?? null;
  if (run_id !== null && typeof run_id !== "string") return null;
  const anchor = raw.origin.anchor ?? null;
  if (anchor !== null && typeof anchor !== "string") return null;
  const anchor_applied_ids = raw.origin.anchor_applied_ids;
  if (
    anchor_applied_ids !== undefined &&
    (!Array.isArray(anchor_applied_ids) ||
      !anchor_applied_ids.every((id) => typeof id === "string"))
  )
    return null;
  if (!valid_hunks(raw.hunks)) return null;

  return with_valid_operations(raw as Proposal);
}

// A hunk of a property holds the YAML text of the version that saved it, and
// this version can write the same property in a different way. The operations
// are the proposal; the hunk only shows them.
function with_valid_operations(proposal: Proposal): Proposal | null {
  if (are_operations_valid(proposal)) return proposal;
  try {
    const refreshed = refresh_frontmatter_hunks(proposal);
    return are_operations_valid(refreshed) ? refreshed : null;
  } catch {
    return null;
  }
}

function are_operations_valid(proposal: Proposal): boolean {
  try {
    validate_edit_operations(proposal);
    return true;
  } catch {
    return false;
  }
}

function valid_conflict(raw: unknown): boolean {
  return (
    is_record(raw) &&
    typeof raw.hunk_id === "string" &&
    typeof raw.start === "number" &&
    typeof raw.end === "number" &&
    typeof raw.reason === "string"
  );
}

function parse_target(raw: unknown): ProposalTarget | null {
  if (!is_record(raw)) return null;
  if (raw.kind === "note" && typeof raw.note_path === "string") {
    return raw as ProposalTarget;
  }
  if (raw.kind === "document" && typeof raw.file_path === "string") {
    return raw as ProposalTarget;
  }
  return null;
}

function valid_hunks(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false;
  for (const hunk of raw) {
    if (!is_record(hunk)) return false;
    if (typeof hunk.id !== "string") return false;
    if (typeof hunk.header !== "string") return false;
    if (typeof hunk.selected !== "boolean") return false;
    if (!valid_lines(hunk.lines)) return false;
  }
  return true;
}

const LINE_KINDS = new Set(["context", "add", "del"]);

function valid_lines(raw: unknown): boolean {
  if (!Array.isArray(raw)) return false;
  for (const line of raw) {
    if (!is_record(line)) return false;
    if (typeof line.kind !== "string" || !LINE_KINDS.has(line.kind)) {
      return false;
    }
    if (typeof line.content !== "string") return false;
    if (line.old_line !== null && typeof line.old_line !== "number") {
      return false;
    }
    if (line.new_line !== null && typeof line.new_line !== "number") {
      return false;
    }
  }
  return true;
}

export function is_record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
