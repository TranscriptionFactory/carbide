import { apply_proposal_hunks } from "$lib/features/assistant/domain/apply_proposal_hunks";
import {
  is_successful_mutating_call,
  MCP_TOOL_PREFIX,
  paths_from_call,
  to_vault_relative_path,
  type AgentToolCall,
} from "$lib/features/assistant/domain/agent_file_ops";
import type { GitDiff } from "$lib/features/git";
import {
  compute_note_revision,
  type Proposal,
  type ProposalHunk,
  type ProposalLine,
  type ProposalLineKind,
  type ProposalOrigin,
} from "$lib/features/assistant";

// Derived from GitDiff rather than imported directly: the git entrypoint
// exposes only the top-level type, and deriving keeps these structurally
// pinned to it so they cannot drift the way the hand-written mirror did.
export type GitDiffHunk = GitDiff["hunks"][number];
export type GitDiffLine = GitDiffHunk["lines"][number];

// A turn's end-of-turn diff, sorted into what the frozen Proposal contract can
// and cannot carry. The contract describes note *content* at a revision
// (assistant/types/proposal.ts) and has no representation for a file coming
// into or going out of existence, so creations and deletions are handled
// outside the queue and counted rather than being forced into it.
export type AgentTurnFileDiff = {
  note_path: string;
  hunks: GitDiffHunk[];
};

export type AgentTurnDiffTriage = {
  renames: NoteRename[];
  modified: AgentTurnFileDiff[];
  created_paths: string[];
  deleted_paths: string[];
  approved_deletions: string[];
  skipped_non_note: string[];
  skipped_binary: string[];
};

export type NoteRename = { from: string; to: string };

export type AgentNoteMoves = {
  renames: NoteRename[];
  approved_deletions: string[];
  unapproved_deletions: string[];
};

const NO_MOVES: AgentNoteMoves = {
  renames: [],
  approved_deletions: [],
  unapproved_deletions: [],
};

// Folded in call order and keyed by the path at the checkpoint, so a chain of
// renames is one rename. A rename needs no approval to stand: it loses no text,
// and restoring its old path alone would leave two notes. A delete does, and an
// unapproved delete of a renamed note drops the rename, so that the original is
// restored.
export function note_moves_from_tools(
  calls: readonly AgentToolCall[],
  vault_path: string,
): AgentNoteMoves {
  const renamed = new Map<string, string>();
  const deleted = new Set<string>();
  const deleted_unapproved = new Set<string>();
  const origin_of = (path: string) =>
    [...renamed].find(([, current]) => current === path)?.[0] ?? path;

  for (const call of calls) {
    if (!is_successful_mutating_call(call)) continue;
    const tool = call.name.replace(MCP_TOOL_PREFIX, "");
    const [path, to] = paths_from_call(call).map((item) =>
      to_vault_relative_path(vault_path, item),
    );
    if (!path) continue;
    const origin = origin_of(path);
    if (tool === "rename_note" && to) {
      deleted.delete(to);
      if (origin === to) renamed.delete(origin);
      else renamed.set(origin, to);
    } else if (tool === "delete_note") {
      renamed.delete(origin);
      if (!call.approved) deleted_unapproved.add(origin);
      deleted.add(origin);
    }
  }

  return {
    renames: [...renamed].map(([from, to]) => ({ from, to })),
    approved_deletions: [...deleted].filter(
      (path) => !deleted_unapproved.has(path),
    ),
    unapproved_deletions: [...deleted_unapproved],
  };
}

type ContentLine = GitDiffLine & {
  type: Exclude<GitDiffLine["type"], "no_newline">;
};

const LINE_KIND: Record<ContentLine["type"], ProposalLineKind> = {
  addition: "add",
  deletion: "del",
  context: "context",
};

export function is_note_path(path: string): boolean {
  return /\.md$/i.test(path);
}

// A rename that ends on a note deleted without approval would hide the text of
// that note, so it is dropped. The diff, not the tool calls, tells whether the
// note was there at the checkpoint: create_note can also overwrite a note.
function standing_renames(
  files: ReadonlyMap<string, GitDiffHunk[]>,
  moves: AgentNoteMoves,
): NoteRename[] {
  const deleted = new Set(moves.unapproved_deletions);
  return moves.renames.filter(
    ({ to }) => !deleted.has(to) || is_new_file(files.get(to) ?? []),
  );
}

function is_new_file(hunks: readonly GitDiffHunk[]): boolean {
  const lines = hunks.flatMap(content_lines);
  return lines.length > 0 && lines.every((line) => line.old_line === null);
}

// I-i, the lane's load-bearing safety property. The turn's checkpoint stages
// everything (GitService.create_checkpoint commits with a null file list), so
// the end-of-turn diff contains the user's concurrent edits alongside the
// agent's and cannot tell them apart. Rolling a note back on the strength of
// the diff alone would therefore eat whatever the user typed during the turn.
// The tool transcript is the only record of what the agent actually touched,
// so it, not the diff, decides what is in scope.
export function triage_turn_diff(
  hunks: readonly GitDiffHunk[],
  touched_paths: readonly string[],
  moves: AgentNoteMoves = NO_MOVES,
): AgentTurnDiffTriage {
  const touched = new Set(touched_paths);
  const files = group_by_file(hunks);
  const renames = standing_renames(files, moves);
  const renamed_from = new Set(renames.map((rename) => rename.from));
  const renamed_to = new Set(renames.map((rename) => rename.to));
  const approved_deletions = new Set(moves.approved_deletions);
  const triage: AgentTurnDiffTriage = {
    renames,
    modified: [],
    created_paths: [],
    deleted_paths: [],
    approved_deletions: [],
    skipped_non_note: [],
    skipped_binary: [],
  };

  for (const [note_path, file_hunks] of files) {
    if (!touched.has(note_path) || renamed_to.has(note_path)) continue;
    if (!is_note_path(note_path)) {
      triage.skipped_non_note.push(note_path);
      continue;
    }

    const lines = file_hunks.flatMap(content_lines);
    if (lines.length === 0) {
      triage.skipped_binary.push(note_path);
      continue;
    }

    if (lines.every((line) => line.old_line === null)) {
      triage.created_paths.push(note_path);
    } else if (lines.every((line) => line.new_line === null)) {
      if (renamed_from.has(note_path)) continue;
      if (approved_deletions.has(note_path)) {
        triage.approved_deletions.push(note_path);
      } else {
        triage.deleted_paths.push(note_path);
      }
    } else if (renamed_from.has(note_path)) {
      triage.created_paths.push(note_path);
    } else {
      triage.modified.push({ note_path, hunks: file_hunks });
    }
  }

  return triage;
}

export type AgentTurnProposalInput = {
  file: AgentTurnFileDiff;
  base_content: string;
};

// `base_revision` is derived from the same bytes the caller writes back to
// disk during rollback, never from a re-read, so there is no window in which
// the recorded revision and the file on disk can disagree.
export function build_turn_proposals(
  inputs: readonly AgentTurnProposalInput[],
  origin: ProposalOrigin,
  created_at: number,
): Proposal[] {
  return inputs.flatMap(({ file, base_content }) => {
    const id = proposal_id(origin, created_at, file.note_path);
    const is_crlf = has_only_crlf_endings(base_content);
    const hunks = file.hunks
      .map((hunk, index) => to_proposal_hunk(hunk, id, index, is_crlf))
      .filter(
        (hunk) => apply_proposal_hunks(base_content, [hunk]) !== base_content,
      );
    if (hunks.length === 0) return [];
    const base_revision = compute_note_revision(base_content);
    const proposal: Proposal = {
      id,
      target: { kind: "note" as const, note_path: file.note_path },
      base_revision,
      base_content,
      conversion: "best_effort",
      operations: hunks.map((hunk) => {
        const next = apply_proposal_hunks(base_content, [hunk]);
        let start = 0;
        while (
          start < Math.min(base_content.length, next.length) &&
          base_content[start] === next[start]
        )
          start++;
        let end = base_content.length;
        let next_end = next.length;
        while (
          end > start &&
          next_end > start &&
          base_content[end - 1] === next[next_end - 1]
        ) {
          end--;
          next_end--;
        }
        return {
          kind: "replace_span" as const,
          base_revision,
          hunk_id: hunk.id,
          start,
          end,
          text: next.slice(start, next_end),
        };
      }),
      hunks,
      origin,
      status: "pending",
      created_at,
    };
    return [proposal];
  });
}

function proposal_id(
  origin: ProposalOrigin,
  created_at: number,
  note_path: string,
): string {
  return `${origin.run_id ?? origin.session_id}:${String(created_at)}:${note_path}`;
}

function to_proposal_hunk(
  hunk: GitDiffHunk,
  proposal: string,
  index: number,
  is_crlf: boolean,
): ProposalHunk {
  const lines = content_lines(hunk);
  return {
    id: `${proposal}#${String(index)}`,
    header: hunk.header,
    lines: [
      ...lines.map((line) => to_proposal_line(line, is_crlf)),
      ...last_line_end_change(lines),
    ],
    selected: true,
  };
}

// apply_proposal_hunks splits a note on "\n", so a last line end is an empty
// line after the last line. Only the last line of a file can have no "\n".
function last_line_end_change(lines: readonly ContentLine[]): ProposalLine[] {
  const old_last = lines.findLast((line) => line.old_line !== null);
  const new_last = lines.findLast((line) => line.new_line !== null);
  if (!old_last || !new_last) return [];
  const old_ends = old_last.content.endsWith("\n");
  const new_ends = new_last.content.endsWith("\n");
  if (old_ends === new_ends) return [];
  return old_ends
    ? [empty_line("del", line_after(old_last.old_line), null)]
    : [empty_line("add", null, line_after(new_last.new_line))];
}

function line_after(line_number: number | null): number | null {
  return line_number === null ? null : line_number + 1;
}

function empty_line(
  kind: ProposalLineKind,
  old_line: number | null,
  new_line: number | null,
): ProposalLine {
  return { kind, content: "", old_line, new_line };
}

function to_proposal_line(line: ContentLine, is_crlf: boolean): ProposalLine {
  return {
    kind: LINE_KIND[line.type],
    content: strip_newline(is_crlf ? with_crlf(line.content) : line.content),
    old_line: line.old_line,
    new_line: line.new_line,
  };
}

// libgit2 hands back each line with its terminator attached, and
// apply_proposal_hunks rejoins the applied lines with "\n". Carrying the
// newline through would double every newline in an accepted proposal. A "\r"
// stays with its line: that split and join is on "\n" alone, so the "\r" is what
// keeps the line CRLF.
function strip_newline(content: string): string {
  return content.replace(/\n$/, "");
}

function has_only_crlf_endings(content: string): boolean {
  return content.includes("\r\n") && !/(^|[^\r])\n/.test(content);
}

// Agents often write LF whatever the note uses.
function with_crlf(content: string): string {
  return content.replace(/\r?\n$/, "\r\n");
}

// A unified diff's line stream also carries the "no_newline" marker, file
// headers and hunk headers. The Rust side maps the headers to "context"
// (features/git/service.rs, line_type) and they have no line number on either
// side — real content always has at least one. Splicing them into a note would
// inject "@@ -1,3 +1,4 @@" into the user's prose.
function content_lines(hunk: GitDiffHunk): ContentLine[] {
  return hunk.lines.filter(
    (line): line is ContentLine =>
      line.type !== "no_newline" &&
      (line.old_line !== null || line.new_line !== null),
  );
}

function group_by_file(
  hunks: readonly GitDiffHunk[],
): Map<string, GitDiffHunk[]> {
  const grouped = new Map<string, GitDiffHunk[]>();
  for (const hunk of hunks) {
    const existing = grouped.get(hunk.file_path);
    if (existing) existing.push(hunk);
    else grouped.set(hunk.file_path, [hunk]);
  }
  return grouped;
}
