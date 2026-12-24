import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  AssistantChatStore,
  AssistantProposalStore,
  AssistantRunStore,
  AssistantSessionStore,
  register_assistant_actions,
} from "$lib/features/assistant";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { stub_unattended_runs } from "../helpers/assistant_fixtures";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type {
  ProposalApplyOutcome,
  ProposalRevertOutcome,
  ReadyTurnRevertPlan,
} from "$lib/features/assistant";
import { plan_turn_revert } from "$lib/features/assistant";
import {
  make_proposal,
  make_proposal_hunk,
  make_turn_proposal,
} from "../helpers/assistant_proposal_fixtures";

vi.mock("svelte-sonner", () => ({
  toast: {
    info: vi.fn(),
    error: vi.fn(),
    warning: vi.fn(),
    success: vi.fn(),
  },
}));

function make_outcome(
  overrides: Partial<ProposalApplyOutcome> = {},
): ProposalApplyOutcome {
  return {
    applied: [],
    stale: [],
    failed: [],
    checkpoint: null,
    written_note_paths: [],
    ...overrides,
  };
}

type HarnessOptions = {
  outcome?: ProposalApplyOutcome;
  revert_outcome?: ProposalRevertOutcome;
  open_note?: { path: string; is_dirty: boolean; markdown?: string } | null;
  disk_markdown?: string;
};

function create_harness(options: HarnessOptions = {}) {
  const registry = new ActionRegistry();
  const sessions = new AssistantSessionStore();
  const proposals = new AssistantProposalStore();
  const runs = new AssistantRunStore();
  const tab = new TabStore();
  const proposal_apply = {
    apply_batch: vi.fn().mockResolvedValue(options.outcome ?? make_outcome()),
    reject_batch: vi.fn().mockResolvedValue(undefined),
  };
  const revert_outcome: ProposalRevertOutcome = options.revert_outcome ?? {
    status: "nothing",
  };
  const proposal_revert = {
    revert_turn: vi.fn().mockResolvedValue(revert_outcome),
    revert_session: vi.fn().mockResolvedValue(revert_outcome),
  };
  const editor = {
    open_note: options.open_note
      ? {
          meta: { id: options.open_note.path, path: options.open_note.path },
          is_dirty: options.open_note.is_dirty,
          markdown: options.open_note.markdown ?? "buffer",
        }
      : null,
    mark_clean: vi.fn(),
    update_mtime: vi.fn(),
  };
  const vault = { active_vault_id: "v1" };
  const services = {
    editor: { close_buffer: vi.fn() },
    note: {
      open_note: vi.fn().mockResolvedValue({ status: "ok" }),
      clear_open_note: vi.fn(),
      read_note: vi.fn().mockResolvedValue({
        markdown: options.disk_markdown ?? "disk",
        meta: { mtime_ms: 4_000 },
      }),
    },
    tab: {
      mark_conflict: vi.fn(),
      invalidate_cache: vi.fn(),
      remove_tab: vi.fn(),
    },
  };

  register_assistant_actions({
    registry,
    stores: { tab, editor, vault } as never,
    services: services as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
    assistant_kernel: { stop: vi.fn(), stop_all: vi.fn() } as never,
    assistant_runs: runs,
    assistant_sessions: sessions,
    session_service: { load_session: vi.fn() } as never,
    assistant_proposals: proposals,
    proposal_apply: proposal_apply as never,
    proposal_revert: proposal_revert as never,
    chat_store: new AssistantChatStore(sessions),
    active_document_path: () => null,
    unattended_runs: stub_unattended_runs(),
  });

  return {
    registry,
    proposals,
    proposal_apply,
    proposal_revert,
    runs,
    services,
    editor,
    vault,
  };
}

function ready_plan(): ReadyTurnRevertPlan {
  const plan = plan_turn_revert(
    [
      make_turn_proposal({
        run_id: "run-2",
        created_at: 200,
        note_path: "a.md",
      }),
      make_turn_proposal({
        run_id: "run-3",
        created_at: 300,
        note_path: "c.md",
      }),
    ],
    "run-2",
  );
  if (plan.status !== "ready") throw new Error(plan.status);
  return plan;
}

describe("register_assistant_actions — revert actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("assistant_revert_turn: reverts, syncs the restored notes, and stays silent on success", async () => {
    const { registry, proposal_revert, services } = create_harness({
      open_note: { path: "a.md", is_dirty: false },
      revert_outcome: {
        status: "reverted",
        plan: ready_plan(),
        restored_note_paths: ["a.md"],
        failed: [],
      },
    });

    await registry.execute(ACTION_IDS.assistant_revert_turn, "run-2", true);

    expect(proposal_revert.revert_turn).toHaveBeenCalledWith("run-2", {
      confirmed: true,
    });
    expect(services.note.open_note).toHaveBeenCalledWith("a.md", false, {
      force_reload: true,
      cleanup_if_missing: true,
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("assistant_revert_turn: reports a refusal reason without touching notes", async () => {
    const { registry, services } = create_harness({
      open_note: { path: "a.md", is_dirty: false },
      revert_outcome: { status: "refused", reason: "no checkpoint" },
    });

    await registry.execute(ACTION_IDS.assistant_revert_turn, "run-2");

    expect(toast.error).toHaveBeenCalledWith("Could not revert", {
      description: "no checkpoint",
    });
    expect(services.note.open_note).not.toHaveBeenCalled();
  });

  it("assistant_revert_turn: passes confirmed=false by default and surfaces a pending confirmation", async () => {
    const { registry, proposal_revert } = create_harness({
      revert_outcome: {
        status: "needs_confirmation",
        plan: ready_plan(),
        edited_note_paths: [],
      },
    });

    await registry.execute(ACTION_IDS.assistant_revert_turn, "run-2");

    expect(proposal_revert.revert_turn).toHaveBeenCalledWith("run-2", {
      confirmed: false,
    });
    expect(toast.warning).toHaveBeenCalledWith(
      "This revert needs confirmation",
      expect.objectContaining({
        description: expect.stringContaining("also undoes turn 2") as string,
      }),
    );
  });

  it.each([
    [ACTION_IDS.assistant_revert_turn, "revert_turn", "run-2"],
    [ACTION_IDS.assistant_revert_session, "revert_session", "session-1"],
  ] as const)(
    "%s: names the notes the user edited and reverts only from the toast button",
    async (action_id, method, target_id) => {
      const plan = ready_plan();
      const { registry, proposal_revert, services } = create_harness({
        open_note: { path: "a.md", is_dirty: false },
        revert_outcome: {
          status: "needs_confirmation",
          plan,
          edited_note_paths: ["a.md"],
        },
      });

      await registry.execute(action_id, target_id);

      expect(services.note.open_note).not.toHaveBeenCalled();
      const options = vi.mocked(toast.warning).mock.calls[0]?.[1];
      expect(options?.description).toContain("You edited a.md");
      expect(options?.duration).toBe(Number.POSITIVE_INFINITY);
      const action = options?.action as {
        label: string;
        onClick: () => void;
      };
      expect(action.label).toBe("Revert anyway");

      proposal_revert[method].mockResolvedValue({
        status: "reverted",
        plan,
        restored_note_paths: ["a.md"],
        failed: [],
      });
      action.onClick();
      await vi.waitFor(() => {
        expect(services.note.open_note).toHaveBeenCalledTimes(1);
      });

      expect(proposal_revert[method]).toHaveBeenLastCalledWith(target_id, {
        confirmed: true,
        confirmed_proposal_ids: plan.proposals.map((proposal) => proposal.id),
      });
    },
  );

  it("assistant_revert_turn: reports notes that could not be restored", async () => {
    const { registry } = create_harness({
      revert_outcome: {
        status: "reverted",
        plan: ready_plan(),
        restored_note_paths: ["a.md"],
        failed: [{ note_path: "c.md", error: "file not found at commit" }],
      },
    });

    await registry.execute(ACTION_IDS.assistant_revert_turn, "run-2", true);

    expect(toast.error).toHaveBeenCalledWith("Could not restore one note", {
      description: "file not found at commit",
    });
  });

  it("assistant_revert_turn: is a no-op when the turn id is missing", async () => {
    const { registry, proposal_revert } = create_harness();

    await registry.execute(ACTION_IDS.assistant_revert_turn);

    expect(proposal_revert.revert_turn).not.toHaveBeenCalled();
  });

  it("assistant_revert_session: no-op when the session has no applied proposal", async () => {
    const { registry, proposal_revert, services } = create_harness({
      revert_outcome: { status: "nothing" },
    });

    await registry.execute(ACTION_IDS.assistant_revert_session, "session-1");

    expect(proposal_revert.revert_session).toHaveBeenCalledWith("session-1", {
      confirmed: false,
    });
    expect(services.note.open_note).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });
});

describe("register_assistant_actions — assistant_clear_runs", () => {
  const spec = {
    kind: "chat",
    label: "q",
    request: { mode: "text", system_prompt: "", messages: [] },
  } as never;

  it("discards terminated records and keeps live ones", async () => {
    const { registry, runs } = create_harness();
    runs.start("done-run", spec, 1);
    runs.set_status("done-run", "done");
    runs.start("failed-run", spec, 2);
    runs.set_error("failed-run", { message: "boom", detail: "boom" });
    runs.start("live-run", spec, 3);
    runs.set_status("live-run", "streaming");

    await registry.execute(ACTION_IDS.assistant_clear_runs);

    expect(runs.all.map((run) => run.id)).toEqual(["live-run"]);
    expect(runs.has_error).toBe(false);
  });
});

// A note proposal writes disk with the watcher suppressed, so accept is the
// only thing that can reconcile the open buffer. Before this, the editor kept
// showing the pre-apply text until the tab was closed and reopened.
describe("register_assistant_actions — apply reconciles the open editor", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("reloads the open note when the applied proposal wrote it", async () => {
    const { registry, services } = create_harness({
      open_note: { path: "note.md", is_dirty: false },
      outcome: make_outcome({
        applied: ["p1"],
        written_note_paths: ["note.md"],
      }),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

    expect(services.editor.close_buffer).toHaveBeenCalledWith("note.md");
    expect(services.note.open_note).toHaveBeenCalledWith("note.md", false, {
      force_reload: true,
      cleanup_if_missing: true,
    });
    expect(services.tab.mark_conflict).not.toHaveBeenCalled();
  });

  // Y3: reloading over a dirty buffer would throw away the user's unsaved
  // edits, and leaving it alone lets autosave write them back over the applied
  // content. The agent path raises a conflict here; so does this one now.
  it("raises a conflict instead of reloading when the open buffer is dirty", async () => {
    const { registry, services } = create_harness({
      open_note: { path: "note.md", is_dirty: true },
      outcome: make_outcome({
        applied: ["p1"],
        written_note_paths: ["note.md"],
      }),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

    expect(services.tab.mark_conflict).toHaveBeenCalledWith("note.md");
    expect(services.editor.close_buffer).not.toHaveBeenCalled();
    expect(services.note.open_note).not.toHaveBeenCalled();
  });

  // The inline AI accept, which reaches this action with the accepted text
  // already in the buffer. Dirty by the editor's bookkeeping, identical on
  // disk: warning about a divergence that does not exist is its own defect.
  it("marks the buffer saved when the write was the buffer's own text", async () => {
    const { registry, services, editor } = create_harness({
      open_note: { path: "note.md", is_dirty: true, markdown: "accepted" },
      disk_markdown: "accepted",
      outcome: make_outcome({
        applied: ["p1"],
        written_note_paths: ["note.md"],
      }),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

    expect(editor.mark_clean).toHaveBeenCalledWith("note.md", 4_000);
    expect(services.tab.mark_conflict).not.toHaveBeenCalled();
    expect(services.editor.close_buffer).not.toHaveBeenCalled();
  });

  it("leaves a clean buffer that disk already agrees with untouched", async () => {
    const { registry, services, editor } = create_harness({
      open_note: { path: "note.md", is_dirty: false, markdown: "same" },
      disk_markdown: "same",
      outcome: make_outcome({
        applied: ["p1"],
        written_note_paths: ["note.md"],
      }),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

    expect(services.editor.close_buffer).not.toHaveBeenCalled();
    expect(services.tab.mark_conflict).not.toHaveBeenCalled();
    expect(editor.mark_clean).not.toHaveBeenCalled();
  });

  it("leaves the editor alone when the applied proposal wrote no note", async () => {
    const { registry, services } = create_harness({
      open_note: { path: "note.md", is_dirty: false },
      outcome: make_outcome({ applied: ["p1"] }),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

    expect(services.editor.close_buffer).not.toHaveBeenCalled();
    expect(services.tab.mark_conflict).not.toHaveBeenCalled();
  });

  it("reconciles every note a batch accept wrote", async () => {
    const { registry, services } = create_harness({
      open_note: { path: "second.md", is_dirty: false },
      outcome: make_outcome({
        applied: ["p1", "p2"],
        written_note_paths: ["first.md", "second.md"],
      }),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposals, ["p1", "p2"]);

    expect(services.editor.close_buffer).toHaveBeenCalledExactlyOnceWith(
      "second.md",
    );
  });

  // apply_batch appends one entry per applied write, so two proposals against
  // one note list it twice. That used to close and force-reload the buffer
  // twice in a row for a note the first pass had already made current.
  it("reloads a note two accepted proposals both wrote only once", async () => {
    const { registry, services } = create_harness({
      open_note: { path: "note.md", is_dirty: false },
      outcome: make_outcome({
        applied: ["p1", "p2"],
        written_note_paths: ["note.md", "note.md"],
      }),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposals, ["p1", "p2"]);

    expect(services.editor.close_buffer).toHaveBeenCalledExactlyOnceWith(
      "note.md",
    );
    expect(services.note.open_note).toHaveBeenCalledExactlyOnceWith(
      "note.md",
      false,
      { force_reload: true, cleanup_if_missing: true },
    );
  });
});

// S6: the outcome used to be discarded, so an accept that applied nothing at
// all looked exactly like one that worked.
describe("register_assistant_actions — accept surfaces its outcome", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("warns that a stale proposal applied nothing", async () => {
    const { registry, proposals } = create_harness({
      outcome: make_outcome({ stale: ["p1"] }),
    });
    proposals.add(make_proposal({ id: "p1", status: "stale" }));

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

    expect(toast.warning).toHaveBeenCalledWith("Proposal is out of date", {
      description:
        "The note changed after the draft was made, so nothing was applied.",
    });
  });

  it.each([
    [
      "unsaved text",
      "note.md",
      true,
      "changed" as const,
      "The note has unsaved text, so nothing was applied. Save the note, then try again.",
    ],
    [
      "a missing note",
      "note.md",
      true,
      "missing" as const,
      "The note is missing or was moved, so nothing was applied.",
    ],
    [
      "a change while another note has unsaved text",
      "other.md",
      true,
      "changed" as const,
      "The note changed after the draft was made, so nothing was applied.",
    ],
  ])(
    "names the cause for %s",
    async (_, open_path, is_dirty, stale_reason, description) => {
      const { registry, proposals } = create_harness({
        outcome: make_outcome({ stale: ["p1"] }),
        open_note: { path: open_path, is_dirty },
      });
      proposals.add(
        make_proposal({
          id: "p1",
          status: "stale",
          stale_reason,
          target: { kind: "note", note_path: "note.md" },
        }),
      );

      await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

      expect(toast.warning).toHaveBeenCalledWith("Proposal is out of date", {
        description,
      });
    },
  );

  it("names the conflict of a typed edit", async () => {
    const { registry, proposals } = create_harness({
      outcome: make_outcome({ stale: ["p1"] }),
    });
    proposals.add(
      make_proposal({
        id: "p1",
        status: "stale",
        conflict: { hunk_id: "h", start: 0, end: 1, reason: "It moved." },
      }),
    );

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

    expect(toast.warning).toHaveBeenCalledWith("Proposal is out of date", {
      description: "It moved.",
    });
  });

  it("reports a failed apply with the underlying reason", async () => {
    const { registry } = create_harness({
      outcome: make_outcome({
        failed: [{ id: "p1", error: "conflict:mtime_mismatch" }],
      }),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

    expect(toast.error).toHaveBeenCalledWith("Could not apply the proposal", {
      description: "conflict:mtime_mismatch",
    });
  });

  it("counts a batch that went stale", async () => {
    const { registry } = create_harness({
      outcome: make_outcome({ stale: ["p1", "p2"] }),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposals, ["p1", "p2"]);

    expect(toast.warning).toHaveBeenCalledWith(
      "2 proposals are out of date",
      expect.anything(),
    );
  });

  it("says nothing when everything applied", async () => {
    const { registry } = create_harness({
      outcome: make_outcome({
        applied: ["p1"],
        written_note_paths: ["note.md"],
      }),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });
});

describe("register_assistant_actions — accept with no undo", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function applied_with(
    outcome: "created" | "skipped" | "unavailable",
    written_note_paths = ["note.md"],
  ) {
    return make_outcome({
      applied: ["p1"],
      written_note_paths,
      checkpoint: { description: "before applying 1 proposal", outcome },
    });
  }

  it("says one time for each vault that an accept has no undo", async () => {
    const { registry, vault } = create_harness({
      outcome: applied_with("unavailable"),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");
    await registry.execute(ACTION_IDS.assistant_accept_proposals, ["p1"]);
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      "Accepted edits have no undo in this vault",
      expect.anything(),
    );

    vault.active_vault_id = "v2";
    await registry.execute(ACTION_IDS.assistant_accept_proposals, ["p1"]);
    expect(toast.warning).toHaveBeenCalledTimes(2);

    vault.active_vault_id = "v1";
    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");
    expect(toast.warning).toHaveBeenCalledTimes(2);
  });

  it.each(["created", "skipped"] as const)(
    "says nothing when the checkpoint is %s",
    async (outcome) => {
      const { registry } = create_harness({ outcome: applied_with(outcome) });

      await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

      expect(toast.warning).not.toHaveBeenCalled();
    },
  );

  it("says nothing until an accept writes a note", async () => {
    const { registry, proposal_apply } = create_harness({
      outcome: applied_with("unavailable", []),
    });

    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");
    expect(toast.warning).not.toHaveBeenCalled();

    proposal_apply.apply_batch.mockResolvedValue(applied_with("unavailable"));
    await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });
});

describe("register_assistant_actions — proposal actions", () => {
  describe("assistant_accept_proposal", () => {
    it("applies the single proposal id", async () => {
      const { registry, proposal_apply } = create_harness();

      await registry.execute(ACTION_IDS.assistant_accept_proposal, "p1");

      expect(proposal_apply.apply_batch).toHaveBeenCalledExactlyOnceWith([
        "p1",
      ]);
    });

    it("is a no-op when the arg is missing", async () => {
      const { registry, proposal_apply } = create_harness();

      await registry.execute(ACTION_IDS.assistant_accept_proposal);

      expect(proposal_apply.apply_batch).not.toHaveBeenCalled();
    });
  });

  describe("assistant_accept_proposals", () => {
    it("applies the batch of ids", async () => {
      const { registry, proposal_apply } = create_harness();

      await registry.execute(ACTION_IDS.assistant_accept_proposals, [
        "p1",
        "p2",
      ]);

      expect(proposal_apply.apply_batch).toHaveBeenCalledExactlyOnceWith([
        "p1",
        "p2",
      ]);
    });

    it("filters out non-string entries before dispatching", async () => {
      const { registry, proposal_apply } = create_harness();

      await registry.execute(ACTION_IDS.assistant_accept_proposals, [
        "p1",
        42,
        null,
      ]);

      expect(proposal_apply.apply_batch).toHaveBeenCalledExactlyOnceWith([
        "p1",
      ]);
    });

    it("is a no-op for an empty or non-array arg", async () => {
      const { registry, proposal_apply } = create_harness();

      await registry.execute(ACTION_IDS.assistant_accept_proposals, []);
      await registry.execute(ACTION_IDS.assistant_accept_proposals, "p1");

      expect(proposal_apply.apply_batch).not.toHaveBeenCalled();
    });
  });

  describe("assistant_reject_proposal", () => {
    it("rejects the single proposal id", async () => {
      const { registry, proposal_apply } = create_harness();

      await registry.execute(ACTION_IDS.assistant_reject_proposal, "p1");

      expect(proposal_apply.reject_batch).toHaveBeenCalledExactlyOnceWith([
        "p1",
      ]);
    });

    it("is a no-op when the arg is missing", async () => {
      const { registry, proposal_apply } = create_harness();

      await registry.execute(ACTION_IDS.assistant_reject_proposal);

      expect(proposal_apply.reject_batch).not.toHaveBeenCalled();
    });
  });

  describe("assistant_set_proposal_hunk_selected", () => {
    it("toggles the target hunk's selection on the store", async () => {
      const { registry, proposals } = create_harness();
      const hunk = make_proposal_hunk({ id: "h1", selected: true });
      const proposal = make_proposal({ hunks: [hunk] });
      proposals.add(proposal);

      await registry.execute(
        ACTION_IDS.assistant_set_proposal_hunk_selected,
        proposal.id,
        "h1",
        false,
      );

      expect(proposals.get(proposal.id)?.hunks[0]?.selected).toBe(false);
    });

    it("is a no-op when any arg is missing or the wrong type", async () => {
      const { registry, proposals } = create_harness();
      const hunk = make_proposal_hunk({ id: "h1", selected: true });
      const proposal = make_proposal({ hunks: [hunk] });
      proposals.add(proposal);

      await registry.execute(ACTION_IDS.assistant_set_proposal_hunk_selected);
      await registry.execute(
        ACTION_IDS.assistant_set_proposal_hunk_selected,
        proposal.id,
      );
      await registry.execute(
        ACTION_IDS.assistant_set_proposal_hunk_selected,
        proposal.id,
        "h1",
        "not-a-boolean",
      );

      expect(proposals.get(proposal.id)?.hunks[0]?.selected).toBe(true);
    });
  });
});

describe("assistant.open_panel (pin 5)", () => {
  function create_panel_harness(options?: {
    open_note_path?: string | null;
    active_document?: string | null;
    provider_id?: string;
  }) {
    const registry = new ActionRegistry();
    const sessions = new AssistantSessionStore();
    const chat_store = new AssistantChatStore(sessions);
    if (options?.provider_id) chat_store.provider_id = options.provider_id;
    const ui = new UIStore();
    ui.editor_settings.ai_default_provider_id = "ollama";
    const open_note_path = options?.open_note_path ?? null;
    const stores = {
      tab: new TabStore(),
      ui,
      editor: {
        open_note: open_note_path
          ? { meta: { path: open_note_path, title: "note", name: "note" } }
          : null,
      },
    };
    const resolve_provider = vi.fn(() =>
      Promise.resolve({ id: "ollama" } as never),
    );
    const attach = vi.fn();
    registry.register({
      id: ACTION_IDS.assistant_attach_document,
      label: "Attach",
      execute: attach,
    });

    register_assistant_actions({
      registry,
      stores: stores as never,
      services: {} as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
      assistant_kernel: {
        stop: vi.fn(),
        stop_all: vi.fn(),
        resolve_provider,
      } as never,
      assistant_runs: new AssistantRunStore(),
      assistant_sessions: sessions,
      session_service: { load_session: vi.fn() } as never,
      assistant_proposals: new AssistantProposalStore(),
      proposal_apply: {
        apply_batch: vi.fn(),
        reject_batch: vi.fn(),
      } as never,
      proposal_revert: {
        revert_turn: vi.fn(),
        revert_session: vi.fn(),
      } as never,
      chat_store,
      active_document_path: () => options?.active_document ?? null,
      unattended_runs: stub_unattended_runs(),
    });

    return { registry, chat_store, stores, resolve_provider, attach };
  }

  it("shows the assistant view in its location and resolves a provider", async () => {
    const h = create_panel_harness();

    await h.registry.execute(ACTION_IDS.assistant_open_panel);

    expect(h.stores.ui.is_view_visible("assistant")).toBe(true);
    expect(h.stores.ui.active_view("secondary")).toBe("assistant");
    expect(h.resolve_provider).toHaveBeenCalled();
    expect(h.chat_store.provider_id).toBe("ollama");
  });

  it("seeds an untouched conversation with the open note's scope", async () => {
    const h = create_panel_harness({ open_note_path: "notes/plan.md" });

    await h.registry.execute(ACTION_IDS.assistant_open_panel);

    expect(h.chat_store.scope.notes).toEqual(["notes/plan.md"]);
  });

  it("attaches the active editable document instead of scoping", async () => {
    const h = create_panel_harness({
      active_document: "artifacts/report.html",
      open_note_path: "notes/plan.md",
    });

    await h.registry.execute(ACTION_IDS.assistant_open_panel);

    expect(h.attach).toHaveBeenCalledWith("artifacts/report.html");
    expect(h.chat_store.scope.notes).toBeUndefined();
  });

  it("never re-scopes a conversation in progress", async () => {
    const h = create_panel_harness({ open_note_path: "notes/plan.md" });
    h.chat_store.add_user_message("earlier question");

    await h.registry.execute(ACTION_IDS.assistant_open_panel);

    expect(h.chat_store.scope.notes).toBeUndefined();
  });

  it("leaves a user-set scope alone", async () => {
    const h = create_panel_harness({ open_note_path: "notes/plan.md" });
    h.chat_store.set_scope({ folders: ["projects/"] });

    await h.registry.execute(ACTION_IDS.assistant_open_panel);

    expect(h.chat_store.scope).toEqual({ folders: ["projects/"] });
  });

  it("keeps an already-chosen provider", async () => {
    const h = create_panel_harness({ provider_id: "claude" });

    await h.registry.execute(ACTION_IDS.assistant_open_panel);

    expect(h.resolve_provider).not.toHaveBeenCalled();
    expect(h.chat_store.provider_id).toBe("claude");
  });
});
