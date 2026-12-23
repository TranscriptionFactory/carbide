import { describe, expect, it, vi } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import {
  AssistantProposalStore,
  ProposalApplyService,
  ProposalRevertService,
  type Proposal,
} from "$lib/features/assistant";
import { build_turn_proposals } from "$lib/features/assistant/domain/agent_turn_proposals";
import type { ProposalMutation } from "$lib/features/assistant/types/edit_operation";
import { make_turn_proposal } from "../helpers/assistant_proposal_fixtures";
import { require_fixture } from "../helpers/require_fixture";

const BASE = "title\n\nagent line\n\ntail\n";
const ACCEPTED = "title\n\nAGENT LINE\n\ntail\n";

function create_vault(initial: Record<string, string>) {
  const disk = new Map(Object.entries(initial));
  const anchors = new Map<string, Map<string, string>>();
  const proposals = new AssistantProposalStore();
  const ops = new OpStore();
  const notes = {
    read_note: vi.fn((path: string) => Promise.resolve(disk.get(path) ?? null)),
    write_note: vi.fn((path: string, content: string) => {
      disk.set(path, content);
      return Promise.resolve();
    }),
  };
  const mutations = {
    current_vault: () => "vault",
    prepare_rename: vi.fn(),
    anchor_mutations: vi.fn((paths: string[], anchor: string) =>
      Promise.resolve(
        paths
          .map((path) => ({
            path,
            before: disk.get(path) ?? null,
            after: anchors.get(anchor)?.get(path) ?? null,
          }))
          .filter((item) => item.before !== item.after),
      ),
    ),
    apply_mutations: vi.fn((items: ProposalMutation[]) => {
      for (const { path, after } of items) {
        if (after === null) disk.delete(path);
        else disk.set(path, after);
      }
      return Promise.resolve();
    }),
  };
  const checkpoint = {
    create_checkpoint: vi.fn(() => Promise.resolve("created" as const)),
  };
  const apply = new ProposalApplyService({
    proposals,
    ops,
    notes,
    mutations,
    git: checkpoint,
    documents: { read_document: () => null, stage_document: () => false },
  });
  const revert = new ProposalRevertService({
    proposals,
    ops,
    notes,
    mutations,
    checkpoint,
    git: {
      get_file_at_commit: (path, anchor) => {
        const content = anchors.get(anchor)?.get(path);
        return content === undefined
          ? Promise.reject(new Error("file not found at commit"))
          : Promise.resolve(content);
      },
    },
  });

  function checkpoint_turn(turn: number) {
    const anchor = `anchor-${String(turn)}`;
    anchors.set(anchor, new Map(disk));
    return {
      session_id: "s1",
      run_id: `run-${String(turn)}`,
      anchor,
      anchor_applied_ids: proposals.proposals
        .filter((proposal) => proposal.status === "applied")
        .map((proposal) => proposal.id),
    };
  }

  function propose(
    turn: number,
    edits: { path: string; from: string; to: string }[],
  ): string[] {
    const origin = checkpoint_turn(turn);
    const built = build_turn_proposals(
      edits.map(({ path, from, to }) => {
        const base_content = require_fixture(disk.get(path));
        const at = base_content.split("\n").indexOf(from) + 1;
        return {
          base_content,
          file: {
            note_path: path,
            hunks: [
              {
                file_path: path,
                header: "@@ @@",
                lines: [
                  {
                    type: "deletion" as const,
                    content: `${from}\n`,
                    old_line: at,
                    new_line: null,
                  },
                  {
                    type: "addition" as const,
                    content: `${to}\n`,
                    old_line: null,
                    new_line: at,
                  },
                ],
              },
            ],
          },
        };
      }),
      origin,
      turn * 100,
    );
    proposals.add_many(built);
    return built.map((proposal: Proposal) => proposal.id);
  }

  async function accept(ids: string[]) {
    const outcome = await apply.apply_batch(ids);
    expect(outcome.applied).toEqual(ids);
    checkpoint.create_checkpoint.mockClear();
  }

  return {
    disk,
    proposals,
    notes,
    mutations,
    checkpoint,
    revert,
    checkpoint_turn,
    propose,
    accept,
  };
}

const AGENT_EDIT = { path: "a.md", from: "agent line", to: "AGENT LINE" };

describe("revert over the user's own edits", () => {
  it("asks and changes nothing when the user wrote in the note after the accept", async () => {
    const h = create_vault({ "a.md": BASE });
    await h.accept(h.propose(1, [AGENT_EDIT]));
    const edited = `${ACCEPTED}\nmy own paragraph\n`;
    h.disk.set("a.md", edited);

    const outcome = await h.revert.revert_turn("run-1", { confirmed: false });

    expect(outcome).toMatchObject({
      status: "needs_confirmation",
      edited_note_paths: ["a.md"],
    });
    expect(h.disk.get("a.md")).toBe(edited);
    expect(h.checkpoint.create_checkpoint).not.toHaveBeenCalled();
    expect(h.mutations.apply_mutations).toHaveBeenCalledTimes(1);
    expect(h.proposals.proposals[0]?.status).toBe("applied");
  });

  it("asks when the user wrote in the note between the checkpoint and the accept", async () => {
    const h = create_vault({ "a.md": BASE });
    const ids = h.propose(1, [AGENT_EDIT]);
    h.disk.set("a.md", `${BASE}\nwritten before the accept\n`);
    await h.accept(ids);

    const outcome = await h.revert.revert_turn("run-1", { confirmed: false });

    expect(outcome).toMatchObject({
      status: "needs_confirmation",
      edited_note_paths: ["a.md"],
    });
    expect(h.disk.get("a.md")).toContain("written before the accept");
  });

  it("restores the checkpoint once the user confirms", async () => {
    const h = create_vault({ "a.md": BASE });
    await h.accept(h.propose(1, [AGENT_EDIT]));
    h.disk.set("a.md", `${ACCEPTED}\nmy own paragraph\n`);

    const outcome = await h.revert.revert_turn("run-1", { confirmed: true });

    expect(outcome.status).toBe("reverted");
    expect(h.disk.get("a.md")).toBe(BASE);
    expect(h.checkpoint.create_checkpoint).toHaveBeenCalledTimes(1);
  });

  it("does not ask when the note still holds the accepted text", async () => {
    const h = create_vault({ "a.md": BASE });
    await h.accept(h.propose(1, [AGENT_EDIT]));

    const outcome = await h.revert.revert_turn("run-1", { confirmed: false });

    expect(outcome.status).toBe("reverted");
    expect(h.disk.get("a.md")).toBe(BASE);
  });

  it("does not ask when two turns wrote the same note and the newest is reverted", async () => {
    const h = create_vault({ "a.md": BASE });
    await h.accept(h.propose(1, [AGENT_EDIT]));
    await h.accept(h.propose(2, [{ path: "a.md", from: "tail", to: "TAIL" }]));

    const outcome = await h.revert.revert_turn("run-2", { confirmed: false });

    expect(outcome.status).toBe("reverted");
    expect(h.disk.get("a.md")).toBe(ACCEPTED);
  });

  it("names only the notes that the user edited", async () => {
    const h = create_vault({ "a.md": BASE, "b.md": BASE });
    await h.accept(h.propose(1, [AGENT_EDIT, { ...AGENT_EDIT, path: "b.md" }]));
    h.disk.set("b.md", `${ACCEPTED}mine\n`);

    expect(
      await h.revert.revert_turn("run-1", { confirmed: false }),
    ).toMatchObject({
      status: "needs_confirmation",
      edited_note_paths: ["b.md"],
    });
  });

  it("asks for a session revert as well", async () => {
    const h = create_vault({ "a.md": BASE });
    await h.accept(h.propose(1, [AGENT_EDIT]));
    h.disk.set("a.md", `${ACCEPTED}mine\n`);

    expect(
      await h.revert.revert_session("s1", { confirmed: false }),
    ).toMatchObject({
      status: "needs_confirmation",
      edited_note_paths: ["a.md"],
    });
    expect(h.disk.get("a.md")).toBe(`${ACCEPTED}mine\n`);
  });

  it("does not ask about a note that no longer exists", async () => {
    const h = create_vault({ "a.md": BASE });
    await h.accept(h.propose(1, [AGENT_EDIT]));
    h.disk.delete("a.md");

    const outcome = await h.revert.revert_turn("run-1", { confirmed: false });

    expect(outcome.status).toBe("reverted");
    expect(h.disk.get("a.md")).toBe(BASE);
  });

  it("asks when an applied proposal has no record of what it wrote and the note differs from the checkpoint", async () => {
    const h = create_vault({ "a.md": BASE });
    h.propose(1, [AGENT_EDIT]);
    h.proposals.hydrate([
      make_turn_proposal({
        run_id: "run-1",
        created_at: 100,
        note_path: "a.md",
        anchor: "anchor-1",
        session_id: "s1",
      }),
    ]);
    h.disk.set("a.md", "unknown origin");

    expect(
      await h.revert.revert_turn("run-1", { confirmed: false }),
    ).toMatchObject({
      status: "needs_confirmation",
      edited_note_paths: ["a.md"],
    });
    expect(h.notes.write_note).not.toHaveBeenCalled();
  });

  it("asks again when the confirmed scope no longer matches the applied turns", async () => {
    const h = create_vault({ "a.md": BASE });
    const first = h.propose(1, [AGENT_EDIT]);
    await h.accept(first);
    await h.accept(h.propose(2, [{ path: "a.md", from: "tail", to: "TAIL" }]));

    const outcome = await h.revert.revert_turn("run-1", {
      confirmed: true,
      confirmed_proposal_ids: first,
    });

    expect(outcome.status).toBe("needs_confirmation");
    expect(h.checkpoint.create_checkpoint).not.toHaveBeenCalled();
  });
});

describe("revert of an edit to a note that its turn renamed", () => {
  async function accept_renamed_edit() {
    const h = create_vault({ "old.md": BASE });
    const origin = h.checkpoint_turn(1);
    h.disk.delete("old.md");
    h.disk.set("new.md", BASE);
    const built = build_turn_proposals(
      [{ renamed_to: "new.md", base_content: BASE, content: ACCEPTED }],
      origin,
      100,
    );
    h.proposals.add_many(built);
    await h.accept(built.map((proposal) => proposal.id));
    expect(h.disk.get("new.md")).toBe(ACCEPTED);
    return h;
  }

  it("keeps the note under its new name with the text it had", async () => {
    const h = await accept_renamed_edit();

    const outcome = await h.revert.revert_turn("run-1", { confirmed: false });

    expect(outcome.status).toBe("reverted");
    expect([...h.disk]).toEqual([["new.md", BASE]]);
  });

  it("goes back past a later turn to the text it had", async () => {
    const h = await accept_renamed_edit();
    await h.accept(
      h.propose(2, [{ path: "new.md", from: "tail", to: "TAIL" }]),
    );

    await h.revert.revert_turn("run-1", { confirmed: true });

    expect([...h.disk]).toEqual([["new.md", BASE]]);
  });

  it("asks when the user edited the note after the accept", async () => {
    const h = await accept_renamed_edit();
    h.disk.set("new.md", `${ACCEPTED}mine\n`);

    expect(
      await h.revert.revert_turn("run-1", { confirmed: false }),
    ).toMatchObject({
      status: "needs_confirmation",
      edited_note_paths: ["new.md"],
    });
    expect(h.disk.get("new.md")).toContain("mine");
  });
});
