import {
  rename_hunk_header,
  valid_note_operation_path,
} from "$lib/features/assistant/domain/edit_operations";
import {
  is_reviewable,
  proposal_path,
  type Proposal,
  type ProposalTarget,
} from "$lib/features/assistant/types/proposal";
import type { EditOperation } from "$lib/features/assistant/types/edit_operation";
import {
  is_path_same_or_descendant,
  rebase_path,
} from "$lib/shared/utils/path";

export type PathMove = { from: string; to: string };

// The moves happened together, so each path takes one move: a swap of two notes
// must not bring a proposal back to its old note.
function moved_path(path: string, moves: readonly PathMove[]): string {
  const move = moves.find(({ from }) => is_path_same_or_descendant(path, from));
  return move ? rebase_path(path, move.from, move.to) : path;
}

// The destination of a proposed rename names no note yet. It moves only with
// the folder that holds it.
function moved_destination(path: string, moves: readonly PathMove[]): string {
  return moved_path(
    path,
    moves.filter(({ from }) => from !== path),
  );
}

function moved_target(target: ProposalTarget, path: string): ProposalTarget {
  return target.kind === "note"
    ? { ...target, note_path: path }
    : { ...target, file_path: path };
}

function moved_operation(
  operation: EditOperation,
  moves: readonly PathMove[],
): EditOperation {
  if (operation.kind !== "rename_with_repair") return operation;
  const to_path = moved_destination(operation.to_path, moves);
  return to_path === operation.to_path ? operation : { ...operation, to_path };
}

function rename_destination(
  operations: readonly EditOperation[] | undefined,
): string | null {
  const rename = operations?.find(
    (operation) => operation.kind === "rename_with_repair",
  );
  return rename?.kind === "rename_with_repair" ? rename.to_path : null;
}

// Returns the same object when no move concerns the proposal, and null when a
// move already gave the note the name that the proposal asks for.
export function follow_moves(
  proposal: Proposal,
  moves: readonly PathMove[],
): Proposal | null {
  if (!is_reviewable(proposal)) return proposal;
  const old_path = proposal_path(proposal.target);
  const path = moved_path(old_path, moves);
  const operations = proposal.operations?.map((operation) =>
    moved_operation(operation, moves),
  );
  const destination = rename_destination(operations);
  const is_same_destination =
    destination === rename_destination(proposal.operations);
  if (path === old_path && is_same_destination) return proposal;
  if (path === destination) return null;

  // An operation cannot name a hidden folder, and the storage refuses a
  // proposal that does.
  const operation_paths = [
    ...(operations && proposal.target.kind === "note" ? [path] : []),
    ...(destination === null ? [] : [destination]),
  ];
  if (!operation_paths.every(valid_note_operation_path)) return proposal;

  const moved: Proposal = {
    ...proposal,
    target: moved_target(proposal.target, path),
    ...(operations ? { operations } : {}),
    hunks:
      destination === null || is_same_destination
        ? proposal.hunks
        : proposal.hunks.map((hunk) => ({
            ...hunk,
            header: rename_hunk_header(destination),
          })),
  };
  if (proposal.target.kind === "note" && proposal.stale_reason === "missing") {
    delete moved.stale_reason;
    moved.status = "pending";
  }
  return moved;
}
