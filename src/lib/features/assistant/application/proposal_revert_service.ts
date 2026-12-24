import { error_message } from "$lib/shared/utils/error_message";
import {
  plan_session_revert,
  plan_turn_revert,
  user_edited_note_paths,
  type NoteRevertState,
  type ReadyTurnRevertPlan,
  type TurnRevertPlan,
} from "$lib/features/assistant/domain/proposal_turns";
import {
  follow_moves_in_review,
  type OnPathsMoved,
} from "$lib/features/assistant/application/follow_moved_proposals";
import type { PathMove } from "$lib/features/assistant/domain/follow_moves";
import type { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import type {
  ProposalCheckpointPort,
  ProposalNotePort,
  ProposalMutationPort,
} from "$lib/features/assistant/ports";
import type { OpStore } from "$lib/app/orchestration/op_store.svelte";
import {
  PROPOSAL_MUTATION_OP,
  proposal_path,
  proposal_mutation_paths,
} from "$lib/features/assistant/types/proposal";
import type { ProposalMutation } from "$lib/features/assistant/types/edit_operation";
import type { RunId } from "$lib/features/assistant/types/run";

// Structural, following AgentProposalGit in agent_proposal_service.ts. The
// git feature's restore_file is deliberately NOT used: it refuses any path
// with uncommitted changes, which is the state of every just-applied note and
// of every note the user edited after applying — exactly what a revert must
// restore. Reading the anchor's bytes and writing them through the note port
// is the same primitive the runner's end-of-turn rollback uses.
export type ProposalRevertGit = {
  get_file_at_commit(file_path: string, commit_hash: string): Promise<string>;
};

export type ProposalRevertDeps = {
  proposals: AssistantProposalStore;
  ops: OpStore;
  notes: ProposalNotePort;
  git: ProposalRevertGit;
  checkpoint: ProposalCheckpointPort;
  mutations?: ProposalMutationPort;
  on_paths_moved?: OnPathsMoved;
};

export type ProposalRevertOptions = {
  confirmed: boolean;
  // The proposals the confirmation named. A turn applied while the question was
  // open widens the plan, and the answer does not cover it.
  confirmed_proposal_ids?: readonly string[];
};

export type ProposalRevertOutcome =
  | {
      status: "reverted";
      plan: ReadyTurnRevertPlan;
      restored_note_paths: string[];
      failed: { note_path: string; error: string }[];
    }
  | {
      status: "needs_confirmation";
      plan: ReadyTurnRevertPlan;
      edited_note_paths: string[];
    }
  | { status: "refused"; reason: string }
  | { status: "nothing" };

export class ProposalRevertService {
  constructor(private readonly deps: ProposalRevertDeps) {}

  revert_turn(
    turn_id: RunId,
    options: ProposalRevertOptions,
  ): Promise<ProposalRevertOutcome> {
    return this.run(
      plan_turn_revert(this.deps.proposals.proposals, turn_id),
      options,
    );
  }

  revert_session(
    session_id: string,
    options: ProposalRevertOptions,
  ): Promise<ProposalRevertOutcome> {
    return this.run(
      plan_session_revert(this.deps.proposals.proposals, session_id),
      options,
    );
  }

  // One checkpoint per revert, mirroring apply_batch: the revert discards
  // edits by contract, so it must itself be undoable, and a failed checkpoint
  // fails the whole revert closed. Each path is restored independently and a
  // proposal is marked reverted only when its note actually went back — a
  // path that failed keeps its proposal applied so the record stays honest.
  private async run(
    plan: TurnRevertPlan,
    options: ProposalRevertOptions,
  ): Promise<ProposalRevertOutcome> {
    if (plan.status !== "ready") return plan;
    const confirmed = options.confirmed && covers_plan(options, plan);
    if (plan.later_turns.length > 0 && !confirmed) {
      return { status: "needs_confirmation", plan, edited_note_paths: [] };
    }

    if (this.deps.ops.is_pending(PROPOSAL_MUTATION_OP)) {
      return {
        status: "refused",
        reason: "Another proposal operation is in progress.",
      };
    }
    this.deps.ops.start(PROPOSAL_MUTATION_OP, Date.now());
    try {
      return await this.restore_plan(plan, confirmed);
    } finally {
      this.deps.ops.reset(PROPOSAL_MUTATION_OP);
    }
  }

  private async restore_plan(
    plan: ReadyTurnRevertPlan,
    confirmed: boolean,
  ): Promise<ProposalRevertOutcome> {
    const vault = this.deps.mutations?.current_vault();
    const reverting = new Set(plan.proposals.map((proposal) => proposal.id));
    const at_anchor = new Set(
      plan.target.proposals[0]?.origin.anchor_applied_ids ?? [],
    );
    const unsafe = this.deps.proposals.proposals.find(
      (proposal) =>
        proposal.status === "applied" &&
        proposal.target.kind === "note" &&
        proposal_mutation_paths(proposal).some((path) =>
          plan.note_paths.includes(path),
        ) &&
        !reverting.has(proposal.id) &&
        !at_anchor.has(proposal.id),
    );
    if (unsafe) {
      return {
        status: "refused",
        reason: `Cannot revert: the checkpoint does not include preserved edits to ${proposal_path(unsafe.target)}.`,
      };
    }

    const structured = plan.proposals.some(
      (proposal) => proposal.mutations !== undefined,
    );
    let restore_mutations: ProposalMutation[] | undefined;
    if (structured) {
      if (!this.deps.mutations)
        return {
          status: "refused",
          reason: "Structured restore support is unavailable.",
        };
      try {
        restore_mutations = keep_renames(
          await this.deps.mutations.anchor_mutations(
            plan.note_paths,
            plan.anchor,
          ),
          plan,
        );
      } catch (error) {
        return { status: "refused", reason: error_message(error) };
      }
    }
    const edited_note_paths = confirmed
      ? []
      : user_edited_note_paths(
          plan,
          await this.note_states(plan, restore_mutations),
        );
    if (vault !== this.deps.mutations?.current_vault())
      return {
        status: "refused",
        reason: "The active vault changed; nothing reverted.",
      };
    if (edited_note_paths.length > 0)
      return { status: "needs_confirmation", plan, edited_note_paths };
    const checkpoint = await this.deps.checkpoint.create_checkpoint(
      `before reverting turn ${String(plan.target.ordinal)}`,
    );
    if (
      checkpoint === "failed" ||
      checkpoint === "unavailable" ||
      vault !== this.deps.mutations?.current_vault()
    ) {
      return {
        status: "refused",
        reason: "checkpoint failed; nothing reverted",
      };
    }

    if (restore_mutations) {
      try {
        if (!this.deps.mutations)
          throw new Error("Structured restore support is unavailable");
        await this.deps.mutations.apply_mutations(restore_mutations);
        for (const proposal of plan.proposals)
          this.deps.proposals.set_status(proposal.id, "reverted");
        if (vault === this.deps.mutations.current_vault()) {
          for (const move of undone_renames(plan))
            follow_moves_in_review(
              this.deps.proposals,
              [move],
              this.deps.on_paths_moved,
            );
        }
        return {
          status: "reverted",
          plan,
          restored_note_paths: plan.note_paths,
          failed: [],
        };
      } catch (error) {
        return {
          status: "reverted",
          plan,
          restored_note_paths: [],
          failed: plan.note_paths.map((note_path) => ({
            note_path,
            error: error_message(error),
          })),
        };
      }
    }
    const restored_note_paths: string[] = [];
    const failed: { note_path: string; error: string }[] = [];
    for (const note_path of plan.note_paths) {
      try {
        await this.restore(note_path, plan);
        restored_note_paths.push(note_path);
      } catch (err) {
        failed.push({ note_path, error: error_message(err) });
      }
    }

    const restored = new Set(restored_note_paths);
    for (const proposal of plan.proposals) {
      if (
        proposal_mutation_paths(proposal).every((path) => restored.has(path))
      ) {
        this.deps.proposals.set_status(proposal.id, "reverted");
      }
    }
    return { status: "reverted", plan, restored_note_paths, failed };
  }

  // The structured restore already carries both sides of every note it would
  // change, read together; a note it leaves out matches the checkpoint. A note
  // absent from the checkpoint reads as null here, and its restore reports why.
  private async note_states(
    plan: ReadyTurnRevertPlan,
    restore_mutations: ProposalMutation[] | undefined,
  ): Promise<NoteRevertState[]> {
    if (restore_mutations) {
      return restore_mutations.map(({ path, before, after }) => ({
        path,
        disk: before,
        anchor: after,
      }));
    }
    return Promise.all(
      plan.note_paths.map(async (path) => ({
        path,
        disk: await this.deps.notes.read_note(path),
        anchor: await this.text_to_restore(path, plan).catch(() => null),
      })),
    );
  }

  // The note port's write is guarded by the mtime of its last read, so the
  // read is not optional: without it the guard compares against the read
  // taken before the apply and refuses the restore as a conflict.
  private async restore(
    note_path: string,
    plan: ReadyTurnRevertPlan,
  ): Promise<void> {
    const content = await this.text_to_restore(note_path, plan);
    const current = await this.deps.notes.read_note(note_path);
    if (current === null) throw new Error("the note no longer exists");
    if (current === content) return;
    await this.deps.notes.write_note(note_path, content);
  }

  private async text_to_restore(
    note_path: string,
    plan: ReadyTurnRevertPlan,
  ): Promise<string> {
    return (
      text_after_rollback(note_path, plan) ??
      (await this.deps.git.get_file_at_commit(note_path, plan.anchor))
    );
  }
}

// The last rename goes first, so a chain of renames ends at the first name.
function undone_renames(plan: ReadyTurnRevertPlan): PathMove[] {
  return plan.proposals
    .flatMap(({ target, operations, mutations }) =>
      (mutations ? (operations ?? []) : []).flatMap((operation) =>
        operation.kind === "rename_with_repair"
          ? [{ from: operation.to_path, to: proposal_path(target) }]
          : [],
      ),
    )
    .reverse();
}

function covers_plan(
  { confirmed_proposal_ids }: ProposalRevertOptions,
  plan: ReadyTurnRevertPlan,
): boolean {
  if (!confirmed_proposal_ids) return true;
  const named = new Set(confirmed_proposal_ids);
  return plan.proposals.every((proposal) => named.has(proposal.id));
}

// The checkpoint has the names from before the turn. The renames of the turn
// stand, so a note takes back the text that its first proposal started from. A
// note whose first recorded write created it goes.
function keep_renames(
  mutations: readonly ProposalMutation[],
  plan: ReadyTurnRevertPlan,
): ProposalMutation[] {
  return mutations
    .map((mutation) => ({
      ...mutation,
      after:
        text_after_rollback(mutation.path, plan) ??
        mutation.after ??
        text_before_plan(mutation.path, plan),
    }))
    .filter(({ before, after }) => before !== after);
}

// The end of an agent turn rolls a note back to its checkpoint text, with the
// links to the notes that the turn renamed, and proposes against that text.
function text_after_rollback(
  path: string,
  plan: ReadyTurnRevertPlan,
): string | null {
  const first = plan.proposals.find((proposal) =>
    proposal_mutation_paths(proposal).includes(path),
  );
  return first?.conversion === "best_effort" &&
    proposal_path(first.target) === path
    ? (first.base_content ?? null)
    : null;
}

function text_before_plan(
  path: string,
  plan: ReadyTurnRevertPlan,
): string | null {
  const first = plan.proposals.find((proposal) =>
    proposal.mutations?.some((mutation) => mutation.path === path),
  );
  const write = first?.mutations?.find((mutation) => mutation.path === path);
  if (!first || !write || write.before === null) return null;
  return proposal_path(first.target) === path
    ? (first.base_content ?? write.before)
    : write.before;
}
