import { describe, expect, it } from "vitest";
import { follow_moves_in_review } from "$lib/features/assistant/application/follow_moved_proposals";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import {
  proposal_path,
  type Proposal,
} from "$lib/features/assistant/types/proposal";
import { make_proposal } from "../helpers/assistant_proposal_fixtures";

const on_note = (id: string, note_path: string): Proposal =>
  make_proposal({ id, target: { kind: "note", note_path } });

function queue(...proposals: Proposal[]) {
  const store = new AssistantProposalStore();
  store.add_many(proposals);
  return store;
}

function rows(store: AssistantProposalStore) {
  return store.proposals.map((p) => [
    proposal_path(p.target),
    p.status,
    p.stale_reason,
  ]);
}

describe("the proposals of a note that a move replaced", () => {
  it("stay at the path as missing, also through a chain of later moves", () => {
    const store = queue(on_note("x", "x.md"), on_note("b", "b.md"));

    follow_moves_in_review(store, [{ from: "x.md", to: "b.md" }]);
    follow_moves_in_review(store, [{ from: "b.md", to: "c.md" }]);

    expect(rows(store)).toEqual([
      ["c.md", "pending", undefined],
      ["b.md", "stale", "missing"],
    ]);
  });

  it("are not missing after a swap", () => {
    const store = queue(on_note("a", "a.md"), on_note("b", "b.md"));

    follow_moves_in_review(store, [
      { from: "a.md", to: "b.md" },
      { from: "b.md", to: "a.md" },
    ]);

    expect(rows(store)).toEqual([
      ["b.md", "pending", undefined],
      ["a.md", "pending", undefined],
    ]);
  });

  it("are missing below a replaced folder, but not for a note that left it", () => {
    const store = queue(
      on_note("kept", "dest/f/kept.md"),
      on_note("left", "dest/f/left.md"),
    );

    follow_moves_in_review(store, [
      { from: "dest/f/left.md", to: "dest/left.md" },
      { from: "f", to: "dest/f" },
    ]);

    expect(rows(store)).toEqual([
      ["dest/f/kept.md", "stale", "missing"],
      ["dest/left.md", "pending", undefined],
    ]);
  });

  it("come back only for the ids that an Undo names", () => {
    const store = queue(on_note("old", "b.md"), on_note("older", "b.md"));
    store.set_stale("old", "missing");
    store.set_stale("older", "missing");

    follow_moves_in_review(store, [{ from: "b.md", to: "b.md" }], undefined, {
      proposal_ids: ["old"],
      chat_ids: [],
    });

    expect(rows(store)).toEqual([
      ["b.md", "pending", undefined],
      ["b.md", "stale", "missing"],
    ]);
  });

  it("still follow for a document, whose missing state means a closed tab", () => {
    const store = queue(
      make_proposal({ target: { kind: "document", file_path: "a.txt" } }),
    );
    store.set_stale(store.proposals[0]?.id ?? "", "missing");

    follow_moves_in_review(store, [{ from: "a.txt", to: "b.txt" }]);

    expect(rows(store)).toEqual([["b.txt", "stale", "missing"]]);
  });
});
