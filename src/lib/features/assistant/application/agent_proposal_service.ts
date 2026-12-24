import { build_native_proposal } from "$lib/features/assistant/domain/native_proposals";
import type { NativeProposal } from "$lib/generated/bindings";
import { create_logger } from "$lib/shared/utils/logger";
import { error_message } from "$lib/shared/utils/error_message";
import type { GitDiff } from "$lib/features/git";
import type { OnPathsMoved } from "$lib/features/assistant/application/follow_moved_proposals";
import {
  follow_moves,
  lose_note,
  settle_after_moves,
} from "$lib/features/assistant/domain/follow_moves";
import { proposal_path } from "$lib/features/assistant";
import type {
  Proposal,
  ProposalId,
  ProposalOrigin,
} from "$lib/features/assistant";
import {
  build_turn_proposals,
  content_after_turn,
  is_new_file,
  triage_turn_diff,
  unattributed_changes,
  type AgentNoteMoves,
  type AgentTurnDiffTriage,
  type AgentTurnProposalInput,
  type NoteRename,
  type RenamedNoteEdit,
} from "$lib/features/assistant/domain/agent_turn_proposals";

const log = create_logger("agent_proposal_service");

// The write layer reports a losing mtime comparison as `conflict:mtime_mismatch`
// and a vanished file as `conflict:file_missing`; both mean the same thing here.
const CONFLICT_PREFIX = "conflict:";

const STALE_ERROR =
  "the note changed on disk after the checkpoint; left as it is";

type RestoreOutcome =
  | { status: "restored"; content: string }
  | { status: "stale" }
  | { status: "failed" }
  | { status: "vault_changed" };

type RenamedRestoreOutcome =
  | Exclude<RestoreOutcome, { status: "restored" }>
  | { status: "restored"; content: string; edited_content: string }
  | { status: "unchanged" };

// Narrow structural dependencies rather than the concrete services, following
// AgentCheckpointGit's precedent in agent_runner.ts.
export type AgentProposalGit = {
  get_working_diff(
    file_path: string | null,
    base_ref?: string | null,
  ): Promise<GitDiff>;
  get_file_at_commit(file_path: string, commit_hash: string): Promise<string>;
};

export type AgentProposalNotes = {
  // expected_mtime is the whole staleness guard: the write is refused, and
  // throws, when the note on disk is no longer the one the mtime was read from.
  write_note(
    note_path: string,
    content: string,
    expected_mtime?: number,
  ): Promise<void>;
};

export type AgentProposalLinks = {
  // The text with each link in the form that a rename gives it on disk.
  rewrite_links_in_text(
    vault_id: string,
    markdown: string,
    old_source_path: string,
    new_source_path: string,
    target_map: Readonly<Record<string, string>>,
  ): Promise<string>;
};

export type AgentProposalQueue = {
  add_many(proposals: Proposal[]): void;
  update_reviewable(transform: (proposal: Proposal) => Proposal | null): void;
};

export type AgentTurnProposalRequest = {
  anchor: string | null;
  // The vault the run started in, never a value re-read from the store here:
  // the paths, the anchor and the native payloads below all belong to it.
  vault_id?: string;
  native_proposals?: NativeProposal[];
  origin: ProposalOrigin;
  touched_paths: readonly string[];
  // A shell command states no path, so only the diff can tell what it changed.
  ran_shell_command?: boolean;
  // The renames and approved deletes of the turn, which stand. Absent means
  // none, so every deletion in the diff is restored.
  note_moves?: AgentNoteMoves;
  // The moves that ended after a proposal of another chat came into the queue.
  // Null when no move ended before that, so that the net moves apply to it.
  note_moves_after?: (proposal_id: ProposalId) => AgentNoteMoves | null;
  // Whether that vault is still the active one, re-asked after every await
  // below. The git reads and restores are slow enough for the user to switch
  // vaults underneath them, and neither a write nor a queue publication may
  // land in a vault the run did not start in. The runner owns the pinned
  // identity and supplies this; a request that omits it is unguarded.
  is_run_vault_active?: () => boolean;
  // Read from disk at the agent's last successful write to each path, keyed by
  // vault-relative path. A path with no entry rolls back unguarded, so this is
  // required rather than optional — omitting it is the defect this exists to
  // close, and an optional field invites omitting it again.
  expected_mtimes: Readonly<Record<string, number>>;
};

export type AgentTurnProposalReport = {
  status: "produced" | "no_anchor" | "vault_changed";
  proposed: string[];
  reverted_deletions: string[];
  renamed: NoteRename[];
  approved_deletions: string[];
  kept_creations: string[];
  skipped_non_note: string[];
  skipped_binary: string[];
  // Changed on disk during a turn that ran a shell command, by no edit tool.
  unattributed: string[];
  // Present when git could not tell what the turn changed. Its writes stay on
  // disk, and only its typed proposals are in the queue.
  unread_changes?: { ran_shell_command: boolean; written: string[] };
  // The notes that hold their checkpoint text again, with that text.
  restored: { note_path: string; content: string }[];
  failed: { note_path: string; error: string }[];
};

export interface AgentTurnProposalProducer {
  produce(request: AgentTurnProposalRequest): Promise<AgentTurnProposalReport>;
}

// R7: an agent turn's writes become reviewable proposals instead of silent
// on-disk changes.
//
// The turn's edits are rolled BACK to the checkpoint here and carried forward
// as pending proposals, rather than being left on disk for a later Reject to
// undo. That direction is forced by the frozen contract: apply_proposal_hunks
// splices the new side over the OLD side's line span, so accepting a proposal
// requires the note to still be at its pre-turn content. Leaving the writes in
// place makes every proposal either instantly stale or, worse, splices new
// content at pre-turn offsets over a note that has already moved.
//
// Consequence, accepted by the user when this was escalated: a follow-up turn
// in the same session re-reads notes WITHOUT its own prior-turn edits until
// the user accepts them. Read-after-write within a single turn is unaffected —
// rollback runs after the run's outcome resolves, never during it.
export class AgentProposalService implements AgentTurnProposalProducer {
  constructor(
    private readonly git: AgentProposalGit,
    private readonly notes: AgentProposalNotes,
    private readonly queue: AgentProposalQueue,
    private readonly now_ms: () => number,
    private readonly links: AgentProposalLinks,
    private readonly on_paths_moved?: OnPathsMoved,
  ) {}

  async produce(
    request: AgentTurnProposalRequest,
  ): Promise<AgentTurnProposalReport> {
    const report: AgentTurnProposalReport = {
      status: "produced",
      proposed: [],
      reverted_deletions: [],
      renamed: [],
      approved_deletions: [],
      kept_creations: [],
      skipped_non_note: [],
      skipped_binary: [],
      unattributed: [],
      restored: [],
      failed: [],
    };

    const created_at = this.now_ms();
    const native: Proposal[] = [];
    for (const [index, input] of (request.native_proposals ?? []).entries()) {
      try {
        native.push(
          build_native_proposal(
            input,
            request.origin,
            created_at,
            index,
            request.vault_id,
          ),
        );
      } catch (error) {
        report.failed.push({
          note_path: input.path,
          error: error_message(error),
        });
      }
    }
    report.proposed = native.map((proposal) => proposal_path(proposal.target));
    const names_no_path = request.touched_paths.length === 0;
    if (
      names_no_path &&
      request.native_proposals?.length &&
      !request.ran_shell_command
    ) {
      if (this.vault_changed(request)) return this.abandon(report);
      if (native.length > 0) this.queue.add_many(native);
      return report;
    }

    // Named I5 carve-out. Without an anchor there is no pre-turn content to
    // diff against or restore from, so the turn's writes stay on disk
    // unreviewed. Two ways to get here, both legitimate: a vault that is not a
    // git repo at all (`no_repo` — refusing the turn instead would make agent
    // mode unusable in every non-git vault, D2-2), and an unborn branch, where
    // the checkpoint was skipped because no commit exists yet.
    if (!request.anchor) {
      if (this.vault_changed(request)) return this.abandon(report);
      this.queue_unread_turn(request, native);
      return names_no_path && request.ran_shell_command
        ? report
        : { ...report, status: "no_anchor" };
    }

    const diff = await this.read_turn_diff(request.anchor);
    if (this.vault_changed(request)) return this.abandon(report);
    if (diff === null) {
      this.queue_unread_turn(request, native);
      return {
        ...report,
        unread_changes: {
          ran_shell_command: request.ran_shell_command === true,
          written: [...request.touched_paths],
        },
      };
    }
    const triage = triage_turn_diff(
      diff.hunks,
      request.touched_paths,
      request.note_moves,
    );
    report.renamed = triage.renames;
    report.approved_deletions = triage.approved_deletions;
    report.skipped_non_note = triage.skipped_non_note;
    report.skipped_binary = triage.skipped_binary;
    if (request.ran_shell_command) {
      report.unattributed = unattributed_changes(
        diff.hunks,
        request.touched_paths,
      );
    }

    // R-4: the contract carries note content at a revision and cannot express
    // a file ceasing to exist, so a deletion is restored from the checkpoint
    // and never enters the queue, unless the user approved it. Restoring rather than keeping is the
    // loss-free direction — a restored note is trivially re-deleted, whereas a
    // deletion the user never approved is git archaeology.
    for (const note_path of triage.deleted_paths) {
      const restored = await this.restore_to_anchor(
        request,
        note_path,
        request.anchor,
        request.expected_mtimes[note_path],
        triage.renames,
        report,
      );
      if (restored.status === "vault_changed") return this.abandon(report);
      if (restored.status !== "restored") {
        report.failed.push({
          note_path,
          error:
            restored.status === "stale"
              ? STALE_ERROR
              : "could not restore deleted note from the checkpoint",
        });
        continue;
      }
      report.reverted_deletions.push(note_path);
    }

    // A creation cannot enter the queue for the same reason, and unlike a
    // deletion it CANNOT be rolled back loss-free: the new note exists in no
    // commit, so deleting it would destroy content with no way back. It is
    // therefore left on disk and reported. This is the third named carve-out.
    report.kept_creations = triage.created_paths;

    const inputs: AgentTurnProposalInput[] = [];
    // The hunks of git fit only the checkpoint text. After a rename a note goes
    // back with its links to the new name, so its edits are computed again.
    const has_renames = triage.renames.length > 0;
    const edits_after_renames = has_renames
      ? [
          ...triage.modified.map(({ note_path, hunks }) => ({
            from: note_path,
            to: note_path,
            hunks,
          })),
          ...triage.renamed_edits,
        ]
      : [];
    for (const file of has_renames ? [] : triage.modified) {
      const restored = await this.restore_to_anchor(
        request,
        file.note_path,
        request.anchor,
        request.expected_mtimes[file.note_path],
        triage.renames,
        report,
      );
      if (restored.status === "vault_changed") return this.abandon(report);
      // Fail closed per note: proposing a note we could not roll back would
      // reintroduce exactly the corruption this design exists to prevent.
      if (restored.status !== "restored") {
        report.failed.push({
          note_path: file.note_path,
          error:
            restored.status === "stale"
              ? STALE_ERROR
              : "could not roll the note back to the checkpoint",
        });
        continue;
      }
      inputs.push({ file, base_content: restored.content });
    }

    for (const edit of edits_after_renames) {
      const rolled_back = await this.roll_back_after_renames(
        request,
        edit,
        request.anchor,
        triage,
        report,
      );
      if (rolled_back.status === "vault_changed") return this.abandon(report);
      if (rolled_back.status === "unchanged") continue;
      if (rolled_back.status !== "restored") {
        report.failed.push({
          note_path: edit.to,
          error:
            rolled_back.status === "stale"
              ? STALE_ERROR
              : "could not roll the note back to its checkpoint text",
        });
        continue;
      }
      inputs.push({
        renamed_to: edit.to,
        base_content: rolled_back.content,
        content: rolled_back.edited_content,
      });
    }

    const proposals = build_turn_proposals(inputs, request.origin, created_at);
    if (this.vault_changed(request)) return this.abandon(report);
    // One add_many for the whole turn — the store's contract is that a
    // half-arrived turn must never render.
    this.follow_note_moves(
      request,
      triage.renames,
      triage.approved_deletions,
      triage.vacated,
    );
    // A proposal of this turn can name a new note at the old path of a rename,
    // unless that path holds no note after the turn.
    const queued = [
      ...native.flatMap(
        (proposal) => follow_moves(proposal, triage.vacated) ?? [],
      ),
      ...proposals,
    ];
    this.queue.add_many(queued);
    report.proposed = queued.map((proposal) => proposal_path(proposal.target));

    return report;
  }

  private async read_turn_diff(anchor: string): Promise<GitDiff | null> {
    try {
      return await this.git.get_working_diff(null, anchor);
    } catch (err) {
      log.warn("Could not read the changes of the turn", {
        error: error_message(err),
      });
      return null;
    }
  }

  // With no diff, only the tool calls tell which notes moved or are gone.
  private queue_unread_turn(
    request: AgentTurnProposalRequest,
    native: Proposal[],
  ): void {
    const {
      renames = [],
      approved_deletions = [],
      edited = [],
    }: Partial<AgentNoteMoves> = request.note_moves ?? {};
    const renamed_to = new Set(renames.map(({ to }) => to));
    this.follow_note_moves(
      request,
      renames,
      approved_deletions.filter((path) => !edited.includes(path)),
      renames.filter(({ from }) => !renamed_to.has(from)),
    );
    if (native.length > 0) this.queue.add_many(native);
  }

  private follow_note_moves(
    request: AgentTurnProposalRequest,
    renames: readonly NoteRename[],
    deleted: readonly string[],
    vacated: readonly NoteRename[],
  ): void {
    const standing = new Set(renames.map(({ to }) => to));
    const undone = new Set(
      (request.note_moves?.renames ?? [])
        .map(({ to }) => to)
        .filter((to) => !standing.has(to)),
    );
    this.queue.update_reviewable((proposal) => {
      const path = proposal_path(proposal.target);
      const later = request.note_moves_after?.(proposal.id);
      if (!later) {
        return deleted.includes(path)
          ? lose_note(proposal)
          : settle_after_moves(proposal, renames);
      }
      if (
        later.approved_deletions.includes(path) &&
        !later.edited.includes(path)
      )
        return lose_note(proposal);
      const later_renames = later.renames.filter(({ to }) => !undone.has(to));
      const settled = settle_after_moves(proposal, later_renames);
      // An edit that started before a rename can name the old path. When no note
      // is there now, that path can only mean the renamed note.
      return settled === proposal ? follow_moves(proposal, vacated) : settled;
    });
    if (renames.length > 0) this.on_paths_moved?.(renames);
  }

  private vault_changed(request: AgentTurnProposalRequest): boolean {
    return request.is_run_vault_active?.() === false;
  }

  // What was already restored stays in the report, because it happened and the
  // log is the only record of it. `proposed` is cleared: nothing reached the
  // queue, and a report claiming otherwise would be read as a promise of
  // reviewable proposals that do not exist.
  private abandon(report: AgentTurnProposalReport): AgentTurnProposalReport {
    log.warn("The active vault changed mid-turn; nothing was queued", {
      restored: report.reverted_deletions.length,
    });
    return { ...report, status: "vault_changed", proposed: [] };
  }

  // The renames stand, so the checkpoint text goes back under the name that the
  // note has now, with its links to the names that the other notes have now.
  private async roll_back_after_renames(
    request: AgentTurnProposalRequest,
    { from, to, hunks }: RenamedNoteEdit,
    anchor: string,
    { renames, vacated }: AgentTurnDiffTriage,
    report: AgentTurnProposalReport,
  ): Promise<RenamedRestoreOutcome> {
    const at_checkpoint = is_new_file(hunks)
      ? ""
      : await this.read_at_anchor(to, anchor);
    const original =
      from === to ? at_checkpoint : await this.read_at_anchor(from, anchor);
    if (at_checkpoint === null || original === null)
      return { status: "failed" };

    const left_by_turn = content_after_turn(hunks, at_checkpoint);
    const content = await this.follow_renames(
      request,
      original,
      { from, to },
      renames,
    );
    const edited_content = await this.follow_renames(
      request,
      left_by_turn,
      { from: to, to },
      vacated,
    );
    if (content === null || edited_content === null)
      return { status: "failed" };
    if (left_by_turn === content) return { status: "unchanged" };

    const written = await this.write_restored(
      request,
      to,
      content,
      request.expected_mtimes[to],
    );
    if (written.status === "restored" && content === at_checkpoint) {
      report.restored.push({ note_path: to, content });
    }
    return written.status === "restored"
      ? { ...written, edited_content }
      : written;
  }

  private async follow_renames(
    request: AgentTurnProposalRequest,
    markdown: string,
    source: NoteRename,
    renames: readonly NoteRename[],
  ): Promise<string | null> {
    if (renames.length === 0) return markdown;
    try {
      if (!request.vault_id) throw new Error("The turn names no vault");
      return await this.links.rewrite_links_in_text(
        request.vault_id,
        markdown,
        source.from,
        source.to,
        Object.fromEntries(renames.map(({ from, to }) => [from, to])),
      );
    } catch (err) {
      log.warn("Could not rewrite the links of the checkpoint text", {
        note_path: source.to,
        error: error_message(err),
      });
      return null;
    }
  }

  // Carries back the content written, which is also the content the caller
  // hashes into base_revision — one read, no second read to disagree with.
  // "stale" is separated from "failed" because it is not an error: the note
  // moved under us and leaving it alone is the correct outcome, not a
  // degradation of one.
  private async restore_to_anchor(
    request: AgentTurnProposalRequest,
    note_path: string,
    anchor: string,
    expected_mtime: number | undefined,
    renames: readonly NoteRename[],
    report: AgentTurnProposalReport,
  ): Promise<RestoreOutcome> {
    if (this.vault_changed(request)) return { status: "vault_changed" };

    const at_checkpoint = await this.read_at_anchor(note_path, anchor);
    if (at_checkpoint === null) return { status: "failed" };
    const content = await this.follow_renames(
      request,
      at_checkpoint,
      { from: note_path, to: note_path },
      renames,
    );
    if (content === null) return { status: "failed" };
    const written = await this.write_restored(
      request,
      note_path,
      content,
      expected_mtime,
    );
    if (written.status === "restored" && content === at_checkpoint) {
      report.restored.push({ note_path, content });
    }
    return written;
  }

  private async read_at_anchor(
    note_path: string,
    anchor: string,
  ): Promise<string | null> {
    try {
      return await this.git.get_file_at_commit(note_path, anchor);
    } catch (err) {
      log.warn("Could not read the note at the turn checkpoint", {
        note_path,
        error: error_message(err),
      });
      return null;
    }
  }

  private async write_restored(
    request: AgentTurnProposalRequest,
    note_path: string,
    content: string,
    expected_mtime: number | undefined,
  ): Promise<RestoreOutcome> {
    // The checkpoint read is the last await before the write, and the write is
    // the point of no return: it lands on whichever vault is open now.
    if (this.vault_changed(request)) return { status: "vault_changed" };

    try {
      await this.notes.write_note(note_path, content, expected_mtime);
    } catch (err) {
      const message = error_message(err);
      if (message.startsWith(CONFLICT_PREFIX)) {
        log.info("Left a note that changed during the turn as it is on disk", {
          note_path,
        });
        return { status: "stale" };
      }
      log.warn("Could not restore note to the turn checkpoint", {
        note_path,
        error: message,
      });
      return { status: "failed" };
    }
    return { status: "restored", content };
  }
}
