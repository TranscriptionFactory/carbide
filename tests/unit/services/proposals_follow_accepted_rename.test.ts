import { describe, expect, it } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { ProposalApplyService } from "$lib/features/assistant/application/proposal_apply_service";
import { ProposalRevertService } from "$lib/features/assistant/application/proposal_revert_service";
import { operation_hunks } from "$lib/features/assistant/domain/edit_operations";
import { compute_note_revision } from "$lib/features/assistant/domain/note_revision";
import { follow_moves_in_review } from "$lib/features/assistant/application/follow_moved_proposals";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import type {
  EditOperation,
  ProposalMutation,
} from "$lib/features/assistant/types/edit_operation";
import {
  proposal_path,
  type Proposal,
} from "$lib/features/assistant/types/proposal";
import type { PathMove } from "$lib/features/assistant/domain/follow_moves";
import { make_proposal } from "../helpers/assistant_proposal_fixtures";
import { require_fixture } from "../helpers/require_fixture";

const BODY = "alpha\nbeta\n";

function typed(
  id: string,
  run_id: string,
  note_path: string,
  operation:
    | { kind: "replace_span"; start: number; end: number; text: string }
    | { kind: "rename_with_repair"; to_path: string },
): Proposal {
  const base_revision = compute_note_revision(BODY);
  const operations = [
    { ...operation, base_revision, hunk_id: id } as EditOperation,
  ];
  return make_proposal({
    id,
    target: { kind: "note", note_path },
    base_content: BODY,
    base_revision,
    operations,
    hunks: operation_hunks(BODY, operations),
    created_at: Number(run_id),
    origin: {
      session_id: `session-${run_id}`,
      run_id,
      anchor: "anchor",
      anchor_applied_ids: [],
    },
  });
}

const rename = (id: string, run_id: string, from: string, to_path: string) =>
  typed(id, run_id, from, { kind: "rename_with_repair", to_path });
const edit = (id: string, run_id: string, path: string) =>
  typed(id, run_id, path, {
    kind: "replace_span",
    start: 0,
    end: 5,
    text: "ALPHA",
  });

function setup(proposals_in: Proposal[], links: Record<string, string> = {}) {
  const at_anchor = new Map([["a.md", BODY], ...Object.entries(links)]);
  const files = new Map(at_anchor);
  const proposals = new AssistantProposalStore();
  proposals.add_many(proposals_in);
  const read = (path: string) => files.get(path) ?? null;
  const vault = { id: "vault", after_write: "vault" };
  const mutations = {
    current_vault: () => vault.id,
    prepare_rename: (from: string, to: string) =>
      Promise.resolve<ProposalMutation[]>([
        { path: from, before: read(from), after: null },
        { path: to, before: read(to), after: read(from) },
        ...[...files]
          .filter(([, text]) => text.includes(`[[${from}]]`))
          .map(([path, text]) => ({
            path,
            before: text,
            after: text.replace(`[[${from}]]`, `[[${to}]]`),
          })),
      ]),
    anchor_mutations: (paths: string[]) =>
      Promise.resolve(
        paths.map((path) => ({
          path,
          before: read(path),
          after: at_anchor.get(path) ?? null,
        })),
      ),
    apply_mutations: (items: ProposalMutation[]) => {
      if (items.some(({ path, before }) => read(path) !== before))
        return Promise.reject(new Error("conflict"));
      for (const { path, after } of items) {
        if (after === null) files.delete(path);
        else files.set(path, after);
      }
      vault.id = vault.after_write;
      return Promise.resolve();
    },
  };
  const git = { create_checkpoint: () => Promise.resolve("created" as const) };
  const notes = {
    read_note: (path: string) => Promise.resolve(read(path)),
    write_note: (path: string, text: string) => {
      files.set(path, text);
      return Promise.resolve();
    },
  };
  const ops = new OpStore();
  const moved: PathMove[] = [];
  const on_paths_moved = (moves: readonly PathMove[]) => {
    moved.push(...moves);
  };
  const apply = new ProposalApplyService({
    proposals,
    ops,
    mutations,
    notes,
    git,
    documents: { read_document: () => null, stage_document: () => false },
    on_paths_moved,
  });
  const revert = new ProposalRevertService({
    proposals,
    ops,
    mutations,
    notes,
    checkpoint: git,
    on_paths_moved,
    git: {
      get_file_at_commit: (path) =>
        Promise.resolve(require_fixture(at_anchor.get(path))),
    },
  });
  const state = (id: string) => {
    const proposal = require_fixture(proposals.get(id));
    return [proposal_path(proposal.target), proposal.status];
  };
  return { files, proposals, apply, revert, state, vault, moved };
}

describe("a pending edit of a note that an accepted proposal renames", () => {
  it("follows the rename, follows the revert back, and can then be accepted", async () => {
    const h = setup([rename("r", "1", "a.md", "b.md"), edit("e", "2", "a.md")]);

    await h.apply.apply_batch(["r"]);
    expect(h.state("e")).toEqual(["b.md", "pending"]);
    expect(h.state("r")).toEqual(["a.md", "applied"]);

    await h.revert.revert_turn("1", { confirmed: true });
    expect([...h.files]).toEqual([["a.md", BODY]]);
    expect(h.state("e")).toEqual(["a.md", "pending"]);

    expect((await h.apply.apply_batch(["e"])).applied).toEqual(["e"]);
    expect([...h.files]).toEqual([["a.md", "ALPHA\nbeta\n"]]);
  });

  it("can be accepted under the new name", async () => {
    const h = setup([rename("r", "1", "a.md", "b.md"), edit("e", "2", "a.md")]);
    await h.apply.apply_batch(["r"]);

    expect((await h.apply.apply_batch(["e"])).applied).toEqual(["e"]);

    expect([...h.files]).toEqual([["b.md", "ALPHA\nbeta\n"]]);
  });

  it("stays pending under the new name when one batch holds the rename and the edit", async () => {
    const h = setup([rename("r", "1", "a.md", "b.md"), edit("e", "2", "a.md")]);

    await h.apply.apply_batch(["r", "e"]);

    expect(h.state("e")).toEqual(["b.md", "pending"]);
  });

  it("goes back to the first name when a chain of renames is reverted", async () => {
    const second = rename("r2", "2", "b.md", "c.md");
    second.origin = { ...second.origin, session_id: "session-1" };
    const h = setup([
      rename("r1", "1", "a.md", "b.md"),
      second,
      edit("e", "3", "a.md"),
    ]);
    await h.apply.apply_batch(["r1"]);
    await h.apply.apply_batch(["r2"]);
    expect(h.state("e")).toEqual(["c.md", "pending"]);

    await h.revert.revert_session("session-1", { confirmed: true });

    expect([...h.files]).toEqual([["a.md", BODY]]);
    expect(h.state("e")).toEqual(["a.md", "pending"]);
  });

  it("does not move a proposal of a vault that opened during the accept", async () => {
    const h = setup([rename("r", "1", "a.md", "b.md"), edit("e", "2", "a.md")]);
    h.vault.after_write = "other";

    await h.apply.apply_batch(["r"]);

    expect(h.state("e")).toEqual(["a.md", "pending"]);
  });

  it("does not move a proposal of a vault that opened during the revert", async () => {
    const h = setup([rename("r", "1", "a.md", "b.md"), edit("e", "2", "a.md")]);
    await h.apply.apply_batch(["r"]);
    h.vault.after_write = "other";

    await h.revert.revert_turn("1", { confirmed: true });

    expect(h.state("e")).toEqual(["b.md", "pending"]);
  });

  it("stays on a name that the user gave after the rename, and the revert asks first", async () => {
    const h = setup(
      [rename("r", "1", "a.md", "b.md"), edit("e", "2", "a.md")],
      { "link.md": "[[a.md]]" },
    );
    await h.apply.apply_batch(["r"]);
    h.files.set("z.md", require_fixture(h.files.get("b.md")));
    h.files.delete("b.md");
    h.files.set("link.md", "[[z.md]]");
    follow_moves_in_review(h.proposals, [{ from: "b.md", to: "z.md" }]);

    const asked = await h.revert.revert_turn("1", { confirmed: false });
    expect(asked.status).toBe("needs_confirmation");
    expect(h.state("e")).toEqual(["z.md", "pending"]);

    await h.revert.revert_turn("1", { confirmed: true });
    expect(h.state("e")).toEqual(["z.md", "pending"]);
  });
});

describe("the chat scopes when an accepted proposal renames a note", () => {
  const there = { from: "a.md", to: "b.md" };
  const back = { from: "b.md", to: "a.md" };

  it("get the new path, and the old path after Revert", async () => {
    const h = setup([rename("r", "1", "a.md", "b.md")]);

    await h.apply.apply_batch(["r"]);
    expect(h.moved).toEqual([there]);

    await h.revert.revert_turn("1", { confirmed: true });
    expect(h.moved).toEqual([there, back]);
  });

  it("stay when another vault opened during the accept", async () => {
    const h = setup([rename("r", "1", "a.md", "b.md")]);
    h.vault.after_write = "other";

    await h.apply.apply_batch(["r"]);

    expect(h.moved).toEqual([]);
  });
});
