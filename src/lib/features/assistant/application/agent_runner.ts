import type { OpStore } from "$lib/app/orchestration/op_store.svelte";
import type { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { PROPOSAL_MUTATION_OP } from "$lib/features/assistant/types/proposal";
import { create_logger } from "$lib/shared/utils/logger";
import { error_message } from "$lib/shared/utils/error_message";
import { chat_policy } from "$lib/features/ai";
import type { VaultStore } from "$lib/features/vault";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type {
  AssistantChatStore,
  RunEvent,
  RunHandle,
  RunId,
  RunSink,
  RunStarter,
} from "$lib/features/assistant";
import {
  changed_files_from_tools,
  is_mutating_call,
  is_successful_mutating_call,
  paths_from_call,
  rollback_files_from_tools,
  to_vault_relative_path,
  type AgentToolCall,
} from "$lib/features/assistant/domain/agent_file_ops";
import { merge_paths as merge_tool_paths } from "$lib/features/assistant/types/tool_event_fold";
import { session_messages_to_history } from "$lib/features/assistant";
import type { AgentTurnProposalProducer } from "$lib/features/assistant/application/agent_proposal_service";
import { create_session_run_sink } from "$lib/features/assistant/application/session_run_sink";
import { build_turn_report_notice } from "$lib/features/assistant/application/agent_turn_report_notice";

const log = create_logger("agent_runner");

// Declared structurally rather than imported from the git feature, the same
// way this runner has always declared its checkpoint dependency. GitService's
// richer result (which also carries a tag warning on the `created` arm) is
// assignable to this.
export type AgentCheckpointOutcome =
  | { status: "created"; sha: string }
  | { status: "skipped"; sha: string | null }
  | { status: "no_repo" }
  | { status: "failed" };

export type AgentCheckpointGit = {
  create_checkpoint(description: string): Promise<AgentCheckpointOutcome>;
};

export type AgentTurnResult =
  | { status: "done" }
  | { status: "error"; message: string };

// Reads the note's mtime from disk, null when it cannot be read. Disk, never
// the editor store: skip_mtime_guard parks a note's stored mtime at 0, which
// resolves to "no guard" and would reintroduce the unguarded rollback through
// the back door.
export type AgentNoteMtimeReader = (
  note_path: string,
) => Promise<number | null>;

// Captured per turn, keyed by vault-relative path.
type PendingMtimes = Map<string, Promise<number | null>>;

export class AgentRunner {
  private readonly handles = new Map<string, RunHandle>();

  constructor(
    private readonly run_starter: RunStarter,
    private readonly chat_store: AssistantChatStore,
    private readonly vault_store: VaultStore,
    private readonly git: AgentCheckpointGit,
    private readonly refresh_vault: () => Promise<void> | void,
    private readonly sync_changed_notes: (
      paths: string[],
    ) => Promise<void> | void,
    private readonly proposals: AgentTurnProposalProducer,
    private readonly read_note_mtime: AgentNoteMtimeReader,
    private readonly mutations: {
      proposals: AssistantProposalStore;
      ops: OpStore;
    },
  ) {}

  get is_running(): boolean {
    return this.handles.size > 0;
  }

  abort(session_id = this.chat_store.active_id): void {
    if (session_id) this.handles.get(session_id)?.stop();
  }

  async run_turn(
    provider_config: AiProviderConfig,
    prompt: string,
    backend: "acp" | "native",
  ): Promise<AgentTurnResult> {
    const vault = this.vault_store.vault;
    const session = this.chat_store.active;
    if (!vault) return this.fail("No active vault");
    if (!session) return this.fail("No active chat session");

    if (this.mutations.ops.is_pending(PROPOSAL_MUTATION_OP)) {
      return this.fail(
        "Another proposal operation is in progress.",
        session.id,
      );
    }
    this.mutations.ops.start(PROPOSAL_MUTATION_OP, Date.now());
    let anchor: string | null;
    const anchor_applied_ids = this.mutations.proposals.proposals
      .filter(
        (proposal) =>
          proposal.status === "applied" && proposal.target.kind === "note",
      )
      .map((proposal) => proposal.id);
    try {
      anchor = await this.checkpoint();
    } finally {
      this.mutations.ops.reset(PROPOSAL_MUTATION_OP);
    }
    // The kernel reads the vault path when a run starts, so a run started now
    // would act on whichever vault is open.
    if (
      !this.is_run_vault_active(String(vault.id)) ||
      !this.chat_store.store.get(session.id)
    ) {
      return { status: "done" };
    }

    // The prompt is the trailing user message. A retried turn can end on the
    // failed attempt instead, which stays in the replay so the agent knows
    // what it already ran.
    const prompt_is_last = session.messages.at(-1)?.role === "user";
    const history = session_messages_to_history(
      prompt_is_last ? session.messages.slice(0, -1) : session.messages,
    );
    const tool_calls: AgentToolCall[] = [];
    const mtimes: PendingMtimes = new Map();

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
            prompt,
            toolset: chat_policy().toolset,
            auto_approve: session.auto_approve,
            history,
            ...(session.agent_session_id
              ? { resume_session_id: session.agent_session_id }
              : {}),
            backend,
          },
        },
        this.turn_sink(session.id, tool_calls, mtimes),
      );

      this.handles.set(session.id, handle);
      const run_id = handle.id;
      const outcome = await handle.outcome;
      await this.finish_turn(
        anchor,
        run_id,
        session.id,
        tool_calls,
        mtimes,
        anchor_applied_ids,
        String(vault.id),
      );
      if (outcome.status === "error") {
        return { status: "error", message: outcome.error.message };
      }
      return { status: "done" };
    } catch (err) {
      const message = error_message(err);
      this.chat_store.fail_streaming(message, undefined, session.id);
      await this.finish_turn(
        anchor,
        handle?.id ?? null,
        session.id,
        tool_calls,
        mtimes,
        anchor_applied_ids,
        String(vault.id),
      );
      return { status: "error", message };
    } finally {
      if (this.handles.get(session.id) === handle) {
        this.handles.delete(session.id);
      }
    }
  }

  private turn_sink(
    session_id: string,
    tool_calls: AgentToolCall[],
    mtimes: PendingMtimes,
  ): RunSink {
    const transcript = create_session_run_sink({
      runs: { get: () => ({ origin: { session_id } }) },
      sessions: this.chat_store.store,
      on_message_opened: (opened_in, message_id) => {
        this.chat_store.show_streaming(message_id, opened_in);
      },
    });
    return {
      on_event: (run_id, event) => {
        transcript.on_event(run_id, event);
        this.collect_tool_call(event, tool_calls, mtimes);
      },
      // A stopped turn dispatches no terminal event, so the turn's view is
      // closed out from here rather than from the "done" event.
      on_end: (run_id, outcome) => {
        transcript.on_end?.(run_id, outcome);
        if (outcome.status === "error") {
          this.chat_store.fail_streaming(
            outcome.error.message,
            undefined,
            session_id,
          );
          return;
        }
        this.chat_store.finish_streaming(session_id);
      },
    };
  }

  private collect_tool_call(
    event: RunEvent,
    tool_calls: AgentToolCall[],
    mtimes: PendingMtimes,
  ): void {
    if (event.type === "tool_start") {
      tool_calls.push({
        id: event.id,
        name: event.name,
        input_summary: event.input_summary,
        paths: event.paths,
        mutating: event.mutating,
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
    call.edit_operations = event.edit_operations ?? [];
    call.proposals = event.proposals ?? [];
    if (call.proposals.length > 0 && call.edit_operations.length === 0)
      call.mutating = false;
    this.capture_mtimes(call, mtimes);
  }

  // Proposals are produced before the vault refresh, not after: producing them
  // rolls the turn's notes back to the checkpoint, and the refresh plus
  // open-note sync must land on that restored state rather than on content
  // that is about to change underneath them.
  private async finish_turn(
    anchor: string | null,
    run_id: RunId | null,
    session_id: string,
    tool_calls: AgentToolCall[],
    mtimes: PendingMtimes,
    anchor_applied_ids: string[],
    vault_id: string,
  ): Promise<void> {
    if (!this.is_run_vault_active(vault_id)) {
      log.warn("The active vault changed; turn proposals were not queued.");
      return;
    }
    await this.produce_proposals(
      anchor,
      run_id,
      session_id,
      tool_calls,
      mtimes,
      anchor_applied_ids,
      vault_id,
    );
    // The tool paths and the notes to resync belong to the run's vault, so a
    // switch during proposal production takes the refresh with it.
    if (!this.is_run_vault_active(vault_id)) return;
    await this.record_file_changes(tool_calls, session_id);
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
  private capture_mtimes(call: AgentToolCall, mtimes: PendingMtimes): void {
    if (!is_successful_mutating_call(call)) return;
    const vault_path = String(this.vault_store.vault?.path ?? "");
    for (const path of paths_from_call(call)) {
      const relative = to_vault_relative_path(vault_path, path);
      if (relative === "") continue;
      mtimes.set(
        relative,
        this.read_note_mtime(relative).catch(() => null),
      );
    }
  }

  private async resolve_mtimes(
    mtimes: PendingMtimes,
  ): Promise<Record<string, number>> {
    const settled = await Promise.all(
      [...mtimes].map(
        async ([note_path, pending]) => [note_path, await pending] as const,
      ),
    );
    const resolved: Record<string, number> = {};
    for (const [note_path, mtime] of settled) {
      if (mtime !== null && mtime > 0) resolved[note_path] = mtime;
    }
    return resolved;
  }

  // A failure here must not fail the turn: the writes are on disk either way,
  // and losing the review queue is strictly better than losing the reply.
  private async produce_proposals(
    anchor: string | null,
    run_id: RunId | null,
    session_id: string,
    tool_calls: AgentToolCall[],
    mtimes: PendingMtimes,
    anchor_applied_ids: string[],
    vault_id: string,
  ): Promise<void> {
    const vault_path = String(this.vault_store.vault?.path ?? "");
    // Rollback scope, not refresh scope. A denied tool announces its paths
    // before the permission gate and restates them on the terminal event, so
    // the permissive set contains files the agent was never allowed to write —
    // rolling those back reverts a change the user said no to.
    const touched_paths = rollback_files_from_tools(tool_calls, vault_path);
    const native_proposals = tool_calls
      .filter((call) => call.ok)
      .flatMap((call) => call.proposals ?? []);
    if (touched_paths.length === 0 && native_proposals.length === 0) return;

    try {
      // Resolving the mtimes waits on disk reads issued during the turn, which
      // is long enough for the user to open another vault. The pinned identity
      // is re-checked here rather than inside the producer's request, because
      // the producer must never be handed the current vault as if it were the
      // one these paths and payloads came from.
      const expected_mtimes = await this.resolve_mtimes(mtimes);
      if (!this.is_run_vault_active(vault_id)) {
        log.warn(
          "The active vault changed while reading note mtimes; turn proposals were not queued.",
        );
        return;
      }
      const report = await this.proposals.produce({
        anchor,
        origin: { session_id, run_id, anchor, anchor_applied_ids },
        touched_paths,
        expected_mtimes,
        native_proposals,
        vault_id,
        is_run_vault_active: () => this.is_run_vault_active(vault_id),
      });
      log.info("Agent turn proposals", report);
      // An abandoned turn's notice would describe the vault the user just left.
      if (report.status === "vault_changed") return;
      const notice = build_turn_report_notice(report);
      if (notice) {
        this.chat_store.add_assistant_message(notice, [], session_id);
      }
    } catch (err) {
      log.warn("Agent turn proposal production failed", {
        error: error_message(err),
      });
    }
  }

  // Edits a turn made before failing are still on disk; the vault tree and the
  // session's changed-files record have to reflect them either way. A mutating
  // tool whose paths could not be resolved still means the vault is stale, so
  // the refresh is driven by the tool set, not by the resolved paths.
  private async record_file_changes(
    tool_calls: AgentToolCall[],
    session_id: string,
  ): Promise<void> {
    if (!tool_calls.some(is_mutating_call)) return;
    const vault_path = String(this.vault_store.vault?.path ?? "");
    const changed = changed_files_from_tools(tool_calls, vault_path);
    if (changed.length > 0) {
      this.chat_store.add_changed_files(changed, session_id);
    }
    await this.refresh_vault();
    await this.sync_changed_notes(changed);
  }

  private fail(
    message: string,
    session_id: string | null = null,
  ): AgentTurnResult {
    this.chat_store.set_error(message, undefined, session_id);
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
  private async checkpoint(): Promise<string | null> {
    try {
      const result = await this.git.create_checkpoint("before agent turn");
      switch (result.status) {
        case "created":
          return result.sha;
        case "skipped":
          return result.sha;
        case "no_repo":
        case "failed":
          return null;
      }
    } catch (err) {
      log.warn("Agent checkpoint failed", { error: error_message(err) });
      return null;
    }
  }
}
