import type { OpStore } from "$lib/app/orchestration/op_store.svelte";
import type { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { PROPOSAL_MUTATION_OP } from "$lib/features/assistant/types/proposal";
import { create_logger } from "$lib/shared/utils/logger";
import { paths_equal_ignore_case } from "$lib/shared/utils/path";
import { error_message } from "$lib/shared/utils/error_message";
import { chat_policy } from "$lib/features/ai";
import type { VaultStore } from "$lib/features/vault";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type {
  AssistantChatStore,
  AssistantSession,
  RunEvent,
  RunHandle,
  RunId,
  RunOutcome,
  RunSink,
  RunStarter,
} from "$lib/features/assistant";
import {
  changed_files_from_tools,
  is_mutating_call,
  is_successful_mutating_call,
  ran_shell_command,
  MCP_TOOL_PREFIX,
  paths_from_call,
  rollback_files_from_tools,
  to_vault_relative_path,
  type AgentToolCall,
} from "$lib/features/assistant/domain/agent_file_ops";
import { merge_paths as merge_tool_paths } from "$lib/features/assistant/types/tool_event_fold";
import { session_messages_to_history } from "$lib/features/assistant";
import type {
  AgentTurnProposalProducer,
  AgentTurnProposalReport,
} from "$lib/features/assistant/application/agent_proposal_service";
import type { RestoredNote } from "$lib/features/assistant/domain/agent_note_sync";
import { prompt_with_open_note } from "$lib/features/assistant/domain/agent_open_note";
import { early_stop_notice } from "$lib/features/assistant/domain/early_stop_notice";
import { classify_outcome } from "$lib/features/assistant/domain/permission_outcome";
import {
  note_moves_from_tools,
  type AgentNoteMoves,
} from "$lib/features/assistant/domain/agent_turn_proposals";
import { is_link_repair } from "$lib/features/assistant/domain/link_repair_match";
import { AgentRunQueue } from "$lib/features/assistant/application/agent_run_queue";
import { create_session_run_sink } from "$lib/features/assistant/application/session_run_sink";
import { build_turn_report_notice } from "$lib/features/assistant/application/agent_turn_report_notice";

const log = create_logger("agent_runner");

const PROPOSAL_MUTATION_POLL_MS = 50;

// Declared structurally rather than imported from the git feature, the same
// way this runner has always declared its checkpoint dependency. GitService's
// richer result (which also carries a tag warning on the `created` arm) is
// assignable to this.
export type AgentCheckpointOutcome =
  | { status: "created"; sha: string }
  | { status: "skipped"; sha: string | null }
  | { status: "no_repo" }
  | { status: "pull_unfinished" }
  | { status: "failed" };

export type AgentCheckpointGit = {
  create_checkpoint(description: string): Promise<AgentCheckpointOutcome>;
};

export type AgentTurnResult =
  | { status: "done" }
  // The turn ended before its answer was complete, or before its run started.
  | { status: "stopped" }
  // No run started, and nothing was written.
  | { status: "refused"; message: string }
  | { status: "error"; message: string };

const PULL_UNFINISHED =
  "The agent did not start because the last git pull is not finished. " +
  "Finish or cancel the pull first in Source Control.";

export type AgentNoteSnapshot = { mtime_ms: number; markdown: string };

// Reads the note from disk, null when it cannot be read. Disk, never the editor
// store: skip_mtime_guard parks a note's stored mtime at 0, which resolves to
// "no guard" and would reintroduce the unguarded rollback through the back door.
export type AgentNoteReader = (
  note_path: string,
) => Promise<AgentNoteSnapshot | null>;

export type AutoApprovePush = (
  agent_session_id: string,
  enabled: boolean,
) => Promise<unknown>;

// Captured per turn, keyed by vault-relative path.
type PendingSnapshots = Map<string, Promise<AgentNoteSnapshot | null>>;

type TurnCheckpoint = { anchor: string | null } | "pull_unfinished";

type AgentTurn = {
  session_id: string;
  // The reply in the transcript, once the run has said or done anything.
  reply_id: string | null;
  vault_id: string;
  anchor: string | null;
  anchor_applied_ids: string[];
  tool_calls: AgentToolCall[];
  snapshots: PendingSnapshots;
  // The first snapshot of each path, where `snapshots` holds the last.
  first_writes: PendingSnapshots;
  conflicts_before: readonly string[];
  auto_approve: { sent: boolean; is_synced: boolean };
  // The call that each open prompt asks about, by request id.
  prompted_calls: Map<string, string>;
  approved_calls: Set<string>;
};

// Null when no rename or delete of the turn ended before the proposal was made.
function note_moves_after(
  proposal_id: string,
  calls: readonly AgentToolCall[],
  vault_path: string,
): AgentNoteMoves | null {
  const is_earlier = ({ queued_at_end }: AgentToolCall) =>
    queued_at_end !== undefined && !queued_at_end.has(proposal_id);
  const earlier = note_moves_from_tools(calls.filter(is_earlier), vault_path);
  const has_moved =
    earlier.renames.length > 0 ||
    earlier.approved_deletions.length > 0 ||
    earlier.unapproved_deletions.length > 0;
  if (!has_moved) return null;
  return note_moves_from_tools(
    calls.filter((call) => !is_earlier(call)),
    vault_path,
  );
}

export class AgentRunner {
  private readonly queue = new AgentRunQueue();

  constructor(
    private readonly run_starter: RunStarter,
    private readonly chat_store: AssistantChatStore,
    private readonly vault_store: VaultStore,
    private readonly git: AgentCheckpointGit,
    private readonly refresh_vault: () => Promise<void> | void,
    private readonly sync_changed_notes: (
      paths: string[],
      restored: readonly RestoredNote[],
    ) => Promise<void> | void,
    private readonly proposals: AgentTurnProposalProducer,
    private readonly read_note: AgentNoteReader,
    private readonly mutations: {
      proposals: AssistantProposalStore;
      ops: OpStore;
    },
    private readonly push_auto_approve: AutoApprovePush,
    // The notes with an open conflict between their unsaved text and disk.
    private readonly conflicted_notes: () => string[],
  ) {}

  async run_turn(
    provider_config: AiProviderConfig,
    prompt: string,
    backend: "acp" | "native",
    is_live: () => boolean = () => true,
    open_note: string | null = null,
  ): Promise<AgentTurnResult> {
    const vault = this.vault_store.vault;
    const session_id = this.chat_store.active?.id;
    if (!vault) return this.fail("No active vault");
    if (!session_id) return this.fail("No active chat session");
    const vault_id = String(vault.id);

    if (this.queue.is_held(vault_id)) {
      this.chat_store.set_loading_stage("waiting", session_id);
    }
    if (!(await this.queue.enter(vault_id, session_id))) {
      this.chat_store.finish_streaming(session_id);
      return { status: "stopped" };
    }
    const can_start = () =>
      is_live() &&
      this.is_run_vault_active(vault_id) &&
      this.chat_store.store.get(session_id) !== null;
    try {
      await this.proposal_mutation_end(
        () => can_start() && !this.chat_store.is_stop_requested(session_id),
      );
      const session = this.chat_store.store.get(session_id);
      if (!can_start() || !session) return { status: "stopped" };
      if (this.chat_store.is_stop_requested(session_id)) {
        this.chat_store.finish_streaming(session_id);
        return { status: "stopped" };
      }
      this.chat_store.set_loading_stage("generating", session_id);
      return await this.run_admitted(
        session,
        vault_id,
        provider_config,
        prompt,
        backend,
        open_note,
      );
    } finally {
      this.queue.release(vault_id);
    }
  }

  // Ends the wait of a run that has not started. It has no kernel run to stop.
  stop_waiting(session_id: string): void {
    this.queue.stop_waiting(session_id);
  }

  // An accept or a revert writes notes and makes its own checkpoint, so the
  // checkpoint of a run comes after it.
  private async proposal_mutation_end(is_wanted: () => boolean): Promise<void> {
    while (this.mutations.ops.is_pending(PROPOSAL_MUTATION_OP) && is_wanted()) {
      await new Promise((resolve) =>
        setTimeout(resolve, PROPOSAL_MUTATION_POLL_MS),
      );
    }
  }

  private async run_admitted(
    session: AssistantSession,
    vault_id: string,
    provider_config: AiProviderConfig,
    prompt: string,
    backend: "acp" | "native",
    open_note: string | null,
  ): Promise<AgentTurnResult> {
    this.mutations.ops.start(PROPOSAL_MUTATION_OP, Date.now());
    let checkpoint: TurnCheckpoint;
    const anchor_applied_ids = this.mutations.proposals.proposals
      .filter(
        (proposal) =>
          proposal.status === "applied" && proposal.target.kind === "note",
      )
      .map((proposal) => proposal.id);
    try {
      checkpoint = await this.checkpoint();
    } finally {
      this.mutations.ops.reset(PROPOSAL_MUTATION_OP);
    }
    // The kernel reads the vault path when a run starts, so a run started now
    // would act on whichever vault is open.
    const current = this.chat_store.store.get(session.id);
    if (!this.is_run_vault_active(vault_id) || !current) {
      return { status: "stopped" };
    }
    if (this.chat_store.is_stop_requested(session.id)) {
      this.chat_store.finish_streaming(session.id);
      return { status: "stopped" };
    }
    if (checkpoint === "pull_unfinished") {
      this.chat_store.finish_streaming(session.id);
      return { status: "refused", message: PULL_UNFINISHED };
    }

    // The prompt is the trailing user message. A retried turn can end on the
    // failed attempt instead, which stays in the replay so the agent knows
    // what it already ran.
    const prompt_is_last = session.messages.at(-1)?.role === "user";
    const history = session_messages_to_history(
      prompt_is_last ? session.messages.slice(0, -1) : session.messages,
    );
    const turn: AgentTurn = {
      session_id: session.id,
      reply_id: null,
      vault_id,
      anchor: checkpoint.anchor,
      anchor_applied_ids,
      tool_calls: [],
      snapshots: new Map(),
      first_writes: new Map(),
      conflicts_before: this.conflicted_notes(),
      // The user can withdraw consent while the checkpoint is made.
      auto_approve: { sent: current.auto_approve, is_synced: false },
      prompted_calls: new Map(),
      approved_calls: new Set(),
    };

    let handle: RunHandle | null = null;

    try {
      handle = await this.run_starter.start(
        {
          kind: "agent",
          label: prompt,
          provider: provider_config,
          origin: { session_id: session.id },
          request: {
            mode: "agent",
            prompt: prompt_with_open_note(prompt, open_note),
            toolset: chat_policy().toolset,
            auto_approve: turn.auto_approve.sent,
            history,
            ...(session.agent_session_id
              ? { resume_session_id: session.agent_session_id }
              : {}),
            backend,
          },
        },
        this.turn_sink(turn),
      );

      this.chat_store.set_turn_run(session.id, handle.id);
      const outcome = await handle.outcome;
      this.report_early_stop(turn, outcome);
      await this.finish_turn(turn, handle.id);
      if (outcome.status === "error") {
        return { status: "error", message: outcome.error.message };
      }
      return { status: outcome.status === "aborted" ? "stopped" : "done" };
    } catch (err) {
      const message = error_message(err);
      this.chat_store.fail_streaming(message, undefined, session.id);
      await this.finish_turn(turn, handle?.id ?? null);
      return { status: "error", message };
    }
  }

  private turn_sink(turn: AgentTurn): RunSink {
    const { session_id } = turn;
    const transcript = create_session_run_sink({
      runs: { get: () => ({ origin: { session_id } }) },
      sessions: this.chat_store.store,
      on_message_opened: (opened_in, message_id) => {
        turn.reply_id = message_id;
        this.chat_store.show_streaming(message_id, opened_in);
      },
    });
    return {
      on_event: (run_id, event) => {
        transcript.on_event(run_id, event);
        this.sync_auto_approve(turn);
        this.collect_consent(event, turn);
        this.collect_tool_call(event, turn);
      },
      // A stopped turn dispatches no terminal event, so the turn's view is
      // closed out from here rather than from the "done" event.
      on_end: (run_id, outcome) => {
        transcript.on_end?.(run_id, outcome);
        if (outcome.status === "error") {
          this.chat_store.fail_streaming(
            outcome.error.message,
            outcome.error.detail,
            session_id,
          );
          return;
        }
        this.chat_store.finish_streaming(session_id);
      },
    };
  }

  // The switch reaches a run through its agent session, which the run names only
  // in its first event. This sends a change that the user made before that.
  private sync_auto_approve({ session_id, auto_approve }: AgentTurn): void {
    if (auto_approve.is_synced) return;
    const session = this.chat_store.store.get(session_id);
    if (!session?.agent_session_id) return;
    auto_approve.is_synced = true;
    if (session.auto_approve === auto_approve.sent) return;
    void this.push_auto_approve(session.agent_session_id, session.auto_approve);
  }

  private collect_consent(
    event: RunEvent,
    { prompted_calls, approved_calls, tool_calls }: AgentTurn,
  ): void {
    if (event.type === "permission_request" && event.tool_call_id) {
      prompted_calls.set(event.request_id, event.tool_call_id);
      return;
    }
    if (event.type !== "permission_resolved") return;
    const call_id = prompted_calls.get(event.request_id);
    if (!call_id) return;
    if (classify_outcome(event.outcome) !== "approved") {
      const call = tool_calls.findLast(({ id }) => id === call_id);
      if (call) call.refused = true;
    } else if (!event.auto) {
      approved_calls.add(call_id);
    }
  }

  private collect_tool_call(
    event: RunEvent,
    { tool_calls, snapshots, first_writes, approved_calls }: AgentTurn,
  ): void {
    if (event.type === "tool_start") {
      tool_calls.push({
        id: event.id,
        name: event.name,
        input_summary: event.input_summary,
        paths: event.paths,
        mutating: event.mutating,
        kind: event.kind,
      });
      return;
    }
    if (event.type !== "tool_end") return;
    // Proposal production reads the accumulated calls, so the union the
    // terminal event restates must land there too.
    const call =
      tool_calls.findLast((c) => c.id === event.id) ??
      tool_calls.findLast((c) => c.name === event.name);
    if (!call) return;
    call.paths = merge_tool_paths(call.paths, event.paths);
    call.mutating = (call.mutating ?? false) || event.mutating;
    call.ok = event.ok;
    call.queued_at_end = new Set(
      this.mutations.proposals.proposals.map(({ id }) => id),
    );
    // Taken, not read: a provider can give a later call the same id.
    call.approved = approved_calls.delete(event.id) && event.ok;
    call.edit_operations = event.edit_operations ?? [];
    call.proposals = event.proposals ?? [];
    if (call.proposals.length > 0 && call.edit_operations.length === 0)
      call.mutating = false;
    this.capture_snapshots(call, snapshots);
    for (const [path, snapshot] of snapshots) {
      if (!first_writes.has(path)) first_writes.set(path, snapshot);
    }
  }

  // Proposals are produced before the vault refresh, not after: producing them
  // rolls the turn's notes back to the checkpoint, and the refresh plus
  // open-note sync must land on that restored state rather than on content
  // that is about to change underneath them.
  private async finish_turn(
    turn: AgentTurn,
    run_id: RunId | null,
  ): Promise<void> {
    if (!this.is_run_vault_active(turn.vault_id)) {
      log.warn("The active vault changed; turn proposals were not queued.");
      return;
    }
    const report = await this.produce_proposals(turn, run_id);
    // The tool paths and the notes to resync belong to the run's vault, so a
    // switch during proposal production takes the refresh with it.
    if (!this.is_run_vault_active(turn.vault_id)) return;
    const restored = report ? await this.restored_notes(turn, report) : [];
    await this.record_file_changes(turn, run_id, restored);
  }

  // The notes whose unsaved text can stay as it is. A conflict from before the turn
  // is about a different text on disk, so it stands. A deleted note cannot be
  // opened, so each buffer of one is older than the delete.
  private async restored_notes(
    turn: AgentTurn,
    report: AgentTurnProposalReport,
  ): Promise<RestoredNote[]> {
    const { conflicts_before, first_writes } = turn;
    const notes = await Promise.all(
      report.restored.map(async ({ note_path, content }) => {
        const first = await first_writes.get(note_path);
        const first_write_ms =
          first?.mtime_ms ??
          (report.reverted_deletions.includes(note_path) ? Infinity : 0);
        return { note_path, content, first_write_ms };
      }),
    );
    return notes.filter(
      ({ note_path }) =>
        !conflicts_before.some((path) =>
          paths_equal_ignore_case(path, note_path),
        ),
    );
  }

  private report_early_stop(turn: AgentTurn, outcome: RunOutcome): void {
    if (outcome.status !== "done" || !outcome.stats) return;
    if (!this.is_run_vault_active(turn.vault_id)) return;
    const notice = early_stop_notice(outcome.stats);
    if (notice) this.add_notice(notice, turn.session_id);
  }

  private add_notice(content: string, session_id: string): void {
    this.chat_store.add_assistant_message(content, [], session_id, {
      notice: true,
    });
  }

  private is_run_vault_active(vault_id: string): boolean {
    return String(this.vault_store.vault?.id ?? "") === vault_id;
  }

  // The staleness guard is only worth anything if the mtime it compares against
  // was read while the agent's write was still the newest thing on disk. A
  // capture taken at the end of the turn would already contain a user edit made
  // during it: the values would match, the guard would pass, and the rollback
  // would destroy exactly the bytes it exists to protect. So the read is issued
  // here, on the terminal event of the write that produced it, and the last one
  // per path wins.
  private capture_snapshots(
    call: AgentToolCall,
    snapshots: PendingSnapshots,
  ): void {
    if (!is_successful_mutating_call(call)) return;
    const vault_path = String(this.vault_store.vault?.path ?? "");
    const paths = paths_from_call(call).map((path) =>
      to_vault_relative_path(vault_path, path),
    );
    const [from, to] = paths;
    if (is_rename(call) && from && to) {
      this.follow_rename({ from, to }, snapshots);
      return;
    }
    for (const path of paths) {
      if (path !== "") snapshots.set(path, this.read_snapshot(path));
    }
  }

  private read_snapshot(path: string): Promise<AgentNoteSnapshot | null> {
    return this.read_note(path).catch(() => null);
  }

  // A rename also repairs the links in other notes, which moves their mtime. A
  // note that differs from its earlier snapshot in any other way holds an edit of
  // the user, so it keeps that snapshot and its rollback is refused as stale.
  private follow_rename(
    rename: { from: string; to: string },
    snapshots: PendingSnapshots,
  ): void {
    const moved = snapshots.get(rename.from);
    snapshots.delete(rename.from);
    if (moved) snapshots.set(rename.to, moved);
    else snapshots.set(rename.to, this.read_snapshot(rename.to));

    for (const [path, earlier] of [...snapshots]) {
      if (path === rename.to && !moved) continue;
      const current = this.read_snapshot(path);
      snapshots.set(
        path,
        Promise.all([earlier, current]).then(([before, after]) =>
          before &&
          after &&
          !is_link_repair(before.markdown, after.markdown, rename)
            ? before
            : (after ?? before),
        ),
      );
    }
  }

  private async resolve_mtimes(
    snapshots: PendingSnapshots,
  ): Promise<Record<string, number>> {
    const settled = await Promise.all(
      [...snapshots].map(
        async ([note_path, pending]) => [note_path, await pending] as const,
      ),
    );
    const resolved: Record<string, number> = {};
    for (const [note_path, snapshot] of settled) {
      if (snapshot && snapshot.mtime_ms > 0) {
        resolved[note_path] = snapshot.mtime_ms;
      }
    }
    return resolved;
  }

  // A failure here must not fail the turn: the writes are on disk either way,
  // and losing the review queue is strictly better than losing the reply.
  private async produce_proposals(
    turn: AgentTurn,
    run_id: RunId | null,
  ): Promise<AgentTurnProposalReport | null> {
    const { session_id, vault_id, anchor, anchor_applied_ids, tool_calls } =
      turn;
    const vault_path = String(this.vault_store.vault?.path ?? "");
    // Rollback scope, not refresh scope. A denied tool announces its paths
    // before the permission gate and restates them on the terminal event, so
    // the permissive set contains files the agent was never allowed to write —
    // rolling those back reverts a change the user said no to.
    const touched_paths = rollback_files_from_tools(tool_calls, vault_path);
    const native_proposals = tool_calls
      .filter((call) => call.ok)
      .flatMap((call) => call.proposals ?? []);
    const ran_shell = tool_calls.some(ran_shell_command);
    if (
      touched_paths.length === 0 &&
      native_proposals.length === 0 &&
      !ran_shell
    )
      return null;

    try {
      // Resolving the mtimes waits on disk reads issued during the turn, which
      // is long enough for the user to open another vault. The pinned identity
      // is re-checked here rather than inside the producer's request, because
      // the producer must never be handed the current vault as if it were the
      // one these paths and payloads came from.
      const expected_mtimes = await this.resolve_mtimes(turn.snapshots);
      if (!this.is_run_vault_active(vault_id)) {
        log.warn(
          "The active vault changed while reading note mtimes; turn proposals were not queued.",
        );
        return null;
      }
      const report = await this.proposals.produce({
        anchor,
        origin: { session_id, run_id, anchor, anchor_applied_ids },
        touched_paths,
        ran_shell_command: ran_shell,
        note_moves: note_moves_from_tools(tool_calls, vault_path),
        note_moves_after: (id) => note_moves_after(id, tool_calls, vault_path),
        expected_mtimes,
        native_proposals,
        vault_id,
        is_run_vault_active: () => this.is_run_vault_active(vault_id),
      });
      log.info("Agent turn proposals", {
        ...report,
        restored: report.restored.map(({ note_path }) => note_path),
      });
      // An abandoned turn's notice would describe the vault the user just left.
      if (report.status === "vault_changed") return null;
      const notice = build_turn_report_notice(report);
      if (notice) this.add_notice(notice, session_id);
      return report;
    } catch (err) {
      log.warn("Agent turn proposal production failed", {
        error: error_message(err),
      });
      return null;
    }
  }

  // Edits a turn made before failing are still on disk; the vault tree and the
  // session's changed-files record have to reflect them either way. A mutating
  // tool whose paths could not be resolved still means the vault is stale, so
  // the refresh is driven by the tool set, not by the resolved paths. The record
  // is a claim to the user, so it holds only the calls that reported success: a
  // denied or refused call names its paths too. A shell command names no path: the
  // watcher syncs the open notes that it wrote.
  private async record_file_changes(
    { session_id, reply_id, tool_calls }: AgentTurn,
    run_id: RunId | null,
    restored: readonly RestoredNote[],
  ): Promise<void> {
    if (tool_calls.length === 0) return;
    const vault_path = String(this.vault_store.vault?.path ?? "");
    const written = rollback_files_from_tools(tool_calls, vault_path);
    if (reply_id) {
      this.chat_store.store.update_message(session_id, reply_id, {
        changed_files: written,
        ...(run_id ? { run_id } : {}),
      });
    }
    const has_written = tool_calls.some(is_mutating_call);
    if (!has_written && !tool_calls.some(ran_shell_command)) return;
    if (written.length > 0) {
      this.chat_store.add_changed_files(written, session_id);
    }
    await this.refresh_vault();
    await this.sync_changed_notes(
      changed_files_from_tools(tool_calls, vault_path),
      restored,
    );
  }

  private fail(message: string): AgentTurnResult {
    this.chat_store.set_error(message, undefined, null);
    return { status: "error", message };
  }

  // The commit the turn's end-of-turn diff anchors to. Anchoring to the
  // checkpoint rather than to HEAD is what makes the autocommit reactor
  // harmless: it can land a commit mid-turn, and a HEAD-anchored diff would
  // silently lose whatever that commit absorbed.
  //
  // `skipped` still yields an anchor — nothing was committed because the tree
  // already matched HEAD, so HEAD is the pre-turn state. Null means no anchor
  // exists (no repo, unborn branch, or a failed checkpoint) and the turn
  // produces no proposals; see the carve-out named in AgentProposalService.
  private async checkpoint(): Promise<TurnCheckpoint> {
    try {
      const result = await this.git.create_checkpoint("before agent turn");
      switch (result.status) {
        case "created":
        case "skipped":
          return { anchor: result.sha };
        case "pull_unfinished":
          return "pull_unfinished";
        case "no_repo":
        case "failed":
          return { anchor: null };
      }
    } catch (err) {
      log.warn("Agent checkpoint failed", { error: error_message(err) });
      return { anchor: null };
    }
  }
}

function is_rename(call: AgentToolCall): boolean {
  return call.name.replace(MCP_TOOL_PREFIX, "") === "rename_note";
}
