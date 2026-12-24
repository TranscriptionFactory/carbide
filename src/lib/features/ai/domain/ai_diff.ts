import type { AiApplyTarget } from "$lib/features/ai/domain/ai_types";
import {
  compute_note_revision,
  type Proposal,
  type ProposalHunk,
  type ProposalLine,
  type ProposalOrigin,
  type ProposalTarget,
} from "$lib/features/assistant";

// I5's producer: the panel and inline surfaces both diff a before/after
// markdown pair and hand the result to the proposal store. This module owns
// the diff *algorithm*, remapped onto ProposalHunk/ProposalLine — the
// assistant contract's shape — rather than a parallel local type, so the
// AI-edit surfaces carry exactly one hunk model.

// `lines` is the full, unwindowed diff — kept alongside `hunks` (the ± 2
// line windows used for display and for the note-path proposal producer)
// because the document-context apply path (out of scope for the proposal
// contract this cycle — see ai_actions.ts's ALLOWED_DIRECT_APPLY) still
// needs to reconstruct a complete output string from a hunk selection.
export type AiDraftDiff = {
  additions: number;
  deletions: number;
  lines: ProposalLine[];
  hunks: ProposalHunk[];
};

const HUNK_CONTEXT_LINES = 2;

export function split_lines(input: string): string[] {
  return input.split("\n");
}

type LinePair = { old_index: number; new_index: number };

// Myers' shortest edit script: the work follows the number of changed lines,
// not the product of the two lengths. `frontiers[d][i]` is the furthest index
// in `left` that `d` changes reach on diagonal `2 * i - d`.
function shortest_edit_pairs(left: string[], right: string[]): LinePair[] {
  const frontiers: Int32Array[] = [];
  let reached_end = false;
  for (let d = 0; !reached_end; d += 1) {
    const previous = frontiers[d - 1];
    const frontier = new Int32Array(d + 1);
    for (let i = 0; i <= d && !reached_end; i += 1) {
      const diagonal = 2 * i - d;
      let x = previous ? step_start(previous, i, d).x : 0;
      while (
        x < left.length &&
        x - diagonal < right.length &&
        left[x] === right[x - diagonal]
      ) {
        x += 1;
      }
      frontier[i] = x;
      reached_end = x >= left.length && x - diagonal >= right.length;
    }
    frontiers.push(frontier);
  }
  return trace_pairs(frontiers, left.length, right.length);
}

function step_start(
  previous: Int32Array,
  i: number,
  d: number,
): { x: number; is_insert: boolean } {
  const after_delete = i === 0 ? -1 : (previous[i - 1] ?? 0) + 1;
  const after_insert = i === d ? -1 : (previous[i] ?? 0);
  return after_insert >= after_delete
    ? { x: after_insert, is_insert: true }
    : { x: after_delete, is_insert: false };
}

function trace_pairs(
  frontiers: Int32Array[],
  left_length: number,
  right_length: number,
): LinePair[] {
  const pairs: LinePair[] = [];
  let x = left_length;
  let y = right_length;
  for (let d = frontiers.length - 1; d >= 0; d -= 1) {
    const previous = frontiers[d - 1];
    const step = previous
      ? step_start(previous, (x - y + d) / 2, d)
      : { x: 0, is_insert: false };
    while (x > step.x) {
      x -= 1;
      y -= 1;
      pairs.push({ old_index: x, new_index: y });
    }
    if (step.is_insert) y -= 1;
    else x -= 1;
  }
  return pairs.reverse();
}

// A line that only one side holds can match nothing, so a rewrite leaves
// little to compare.
function matched_line_pairs(original: string[], revised: string[]): LinePair[] {
  const old_indexes = indexes_shared_with(original, new Set(revised));
  const new_indexes = indexes_shared_with(revised, new Set(original));
  return shortest_edit_pairs(
    old_indexes.map((index) => original[index] ?? ""),
    new_indexes.map((index) => revised[index] ?? ""),
  ).map(({ old_index, new_index }) => ({
    old_index: old_indexes[old_index] ?? 0,
    new_index: new_indexes[new_index] ?? 0,
  }));
}

function indexes_shared_with(lines: string[], other: Set<string>): number[] {
  return lines.flatMap((line, index) => (other.has(line) ? [index] : []));
}

export function diff_lines(
  original: string[],
  revised: string[],
): ProposalLine[] {
  const lines: ProposalLine[] = [];
  let i = 0;
  let j = 0;

  const push_changes_until = (old_end: number, new_end: number) => {
    for (; i < old_end; i += 1) {
      lines.push({
        kind: "del",
        content: original[i] ?? "",
        old_line: i + 1,
        new_line: null,
      });
    }
    for (; j < new_end; j += 1) {
      lines.push({
        kind: "add",
        content: revised[j] ?? "",
        old_line: null,
        new_line: j + 1,
      });
    }
  };

  for (const { old_index, new_index } of matched_line_pairs(
    original,
    revised,
  )) {
    push_changes_until(old_index, new_index);
    lines.push({
      kind: "context",
      content: original[old_index] ?? "",
      old_line: old_index + 1,
      new_line: new_index + 1,
    });
    i = old_index + 1;
    j = new_index + 1;
  }
  push_changes_until(original.length, revised.length);

  return lines;
}

function hunk_ranges(lines: ProposalLine[]) {
  const ranges: Array<{ start: number; end: number }> = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line || line.kind === "context") {
      continue;
    }

    const start = Math.max(0, index - HUNK_CONTEXT_LINES);
    const end = Math.min(lines.length, index + HUNK_CONTEXT_LINES + 1);
    const last_range = ranges[ranges.length - 1];

    if (!last_range || start > last_range.end) {
      ranges.push({ start, end });
      continue;
    }

    last_range.end = Math.max(last_range.end, end);
  }

  return ranges;
}

function hunk_header(lines: ProposalLine[]) {
  const old_start =
    lines.find((line) => line.old_line !== null)?.old_line ??
    lines.find((line) => line.new_line !== null)?.new_line ??
    1;
  const new_start =
    lines.find((line) => line.new_line !== null)?.new_line ??
    lines.find((line) => line.old_line !== null)?.old_line ??
    1;
  const old_count = lines.filter((line) => line.kind !== "add").length;
  const new_count = lines.filter((line) => line.kind !== "del").length;

  return `@@ -${String(old_start)},${String(old_count)} +${String(new_start)},${String(new_count)} @@`;
}

function assign_hunks(lines: ProposalLine[]): ProposalHunk[] {
  const ranges = hunk_ranges(lines);

  return ranges.map((range, index) => {
    const hunk_lines = lines.slice(range.start, range.end);
    return {
      id: `hunk-${String(index + 1)}`,
      header: hunk_header(hunk_lines),
      lines: hunk_lines,
      selected: true,
    };
  });
}

export function create_ai_draft_diff(input: {
  original_text: string;
  draft_text: string;
  target: AiApplyTarget;
}): AiDraftDiff {
  const original_lines = split_lines(input.original_text);
  const draft_lines = split_lines(input.draft_text);
  const lines = diff_lines(original_lines, draft_lines);
  const additions = lines.filter((line) => line.kind === "add").length;
  const deletions = lines.filter((line) => line.kind === "del").length;
  const hunks = assign_hunks(lines);

  return {
    additions,
    deletions,
    lines,
    hunks:
      hunks.length > 0
        ? hunks
        : [
            {
              id: "hunk-1",
              header:
                input.target === "selection"
                  ? "@@ AI selection draft @@"
                  : "@@ AI full note draft @@",
              lines,
              selected: true,
            },
          ],
  };
}

// I5's producer: turns a before/after markdown pair into a Proposal the
// store can hold pending. base_revision is computed against `original_text`
// — the note as it stood before this draft — so the apply service can tell a
// drifted note from an untouched one (R4) when the batch is later accepted.
export function build_proposal(input: {
  target: ProposalTarget;
  original_text: string;
  draft_text: string;
  span: AiApplyTarget;
  origin: ProposalOrigin;
}): Proposal {
  const diff = create_ai_draft_diff({
    original_text: input.original_text,
    draft_text: input.draft_text,
    target: input.span,
  });
  return {
    id: crypto.randomUUID(),
    target: input.target,
    base_revision: compute_note_revision(input.original_text),
    hunks: diff.hunks,
    origin: input.origin,
    status: "pending",
    created_at: Date.now(),
  };
}
