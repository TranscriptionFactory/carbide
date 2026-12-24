import type { AgentTurnProposalReport } from "$lib/features/assistant/application/agent_proposal_service";

const NAME_LIMIT = 3;
// No other surface names these files, so more of them are shown.
const UNATTRIBUTED_NAME_LIMIT = 20;

// AgentProposalService reports a note it refused to roll back with STALE_ERROR,
// whose text is "the note changed on disk after the checkpoint". That is not a
// failure — it is the user's evidence that the edit they made during the turn
// is still the copy on disk — so it is separated out and worded as an outcome.
const STALE_MARKER = "changed on disk";

const NO_ANCHOR_NOTICE =
  "No proposals for this turn: there is no git checkpoint to compare against, " +
  "because the vault is not a git repository or has no commits yet. " +
  "This turn's edits are saved to disk and were not reviewable. " +
  'Run "Initialize Git Repository" from the command palette to make future turns reviewable.';

const HEADER = "Not everything in this turn could be proposed for review:";

const UNREAD_HEADER =
  "Not everything in this turn could be proposed for review, because git could not compare it with the checkpoint:";

// The turn's report reaches log.info and nothing else, so every category below
// is a change the user cannot see and cannot review. Each line states what
// happened AND where the bytes ended up, because "no proposal" is only half the
// news — the other half is that the writes are already on disk.
export function build_turn_report_notice(
  report: AgentTurnProposalReport,
): string | null {
  if (report.status === "no_anchor") return NO_ANCHOR_NOTICE;
  if (report.unread_changes)
    return unread_changes_notice(report.unread_changes, report.failed);

  const stale = report.failed.filter(is_stale);
  const failed = report.failed.filter((entry) => !is_stale(entry));

  const lines = [
    line(
      report.kept_creations,
      "Created, left on disk and not reviewable (a new note is in no commit, so it cannot be rolled back loss-free)",
    ),
    line(
      report.renamed.map(({ from, to }) => `${from} → ${to}`),
      "Renamed and kept under the new name",
    ),
    line(
      report.approved_deletions,
      "Deleted with your approval and moved to the trash",
    ),
    line(
      report.reverted_deletions,
      "Deleted by the agent, restored from the checkpoint",
    ),
    line(
      report.skipped_non_note,
      "Edited on disk outside review — only Markdown notes can be proposed",
    ),
    line(
      report.skipped_binary,
      "Changed with no reviewable text diff, left on disk",
    ),
    line(
      report.unattributed,
      "Changed during this turn by a shell command or by you, left on disk and not reviewable",
      UNATTRIBUTED_NAME_LIMIT,
    ),
    line(
      stale.map((entry) => entry.note_path),
      "Changed on disk during the turn, so your version was kept and nothing was proposed",
    ),
    line(
      failed.map((entry) => entry.note_path),
      "Could not be rolled back to the checkpoint, so the turn's edits are still on disk and unreviewed",
    ),
  ].filter((entry): entry is string => entry !== null);

  if (lines.length === 0) return null;
  return [HEADER, ...lines].join("\n");
}

function unread_changes_notice(
  unread: NonNullable<AgentTurnProposalReport["unread_changes"]>,
  failed: AgentTurnProposalReport["failed"],
): string {
  const lines = [
    unread.ran_shell_command
      ? "- The changes of the shell command could not be read. They are left on disk and not reviewable"
      : null,
    line(
      unread.written,
      "Written by the agent, left on disk and not reviewable",
    ),
    line(
      failed.map((entry) => entry.note_path),
      "Proposed by the agent, but the proposal is not valid",
    ),
  ].filter((entry): entry is string => entry !== null);
  return [UNREAD_HEADER, ...lines].join("\n");
}

function is_stale(entry: { error: string }): boolean {
  return entry.error.includes(STALE_MARKER);
}

function line(
  paths: readonly string[],
  label: string,
  limit = NAME_LIMIT,
): string | null {
  if (paths.length === 0) return null;
  return `- ${label}: ${names(paths, limit)}`;
}

// Compact by contract: a turn that touched forty files must not paste forty
// paths into the transcript.
function names(paths: readonly string[], limit: number): string {
  if (paths.length <= limit) return paths.join(", ");
  const shown = paths.slice(0, limit).join(", ");
  const rest = paths.length - limit;
  return `${shown} and ${String(rest)} more`;
}
