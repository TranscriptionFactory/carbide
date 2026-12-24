import { describe, expect, it } from "vitest";
import {
  operation_hunks,
  validate_edit_operations,
} from "$lib/features/assistant/domain/edit_operations";
import {
  follow_moves,
  type PathMove,
} from "$lib/features/assistant/domain/follow_moves";
import { compute_note_revision } from "$lib/features/assistant/domain/note_revision";
import type { EditOperation } from "$lib/features/assistant/types/edit_operation";
import {
  proposal_path,
  type Proposal,
} from "$lib/features/assistant/types/proposal";
import { make_proposal } from "../helpers/assistant_proposal_fixtures";

const BASE = "body\n";

function typed(
  note_path: string,
  operation:
    | { kind: "replace_span"; start: number; end: number; text: string }
    | { kind: "rename_with_repair"; to_path: string },
): Proposal {
  const base_revision = compute_note_revision(BASE);
  const operations = [
    { ...operation, base_revision, hunk_id: "h" } as EditOperation,
  ];
  return make_proposal({
    target: { kind: "note", note_path },
    base_content: BASE,
    base_revision,
    operations,
    hunks: operation_hunks(BASE, operations),
  });
}

const edit = (note_path: string) =>
  typed(note_path, { kind: "replace_span", start: 0, end: 4, text: "BODY" });
const rename = (note_path: string, to_path: string) =>
  typed(note_path, { kind: "rename_with_repair", to_path });

function path_after(proposal: Proposal, moves: PathMove[]): string | null {
  const moved = follow_moves(proposal, moves);
  return moved && proposal_path(moved.target);
}

describe("follow_moves", () => {
  it("applies the moves of a swap at the same time", () => {
    const swap = [
      { from: "a.md", to: "b.md" },
      { from: "b.md", to: "a.md" },
    ];

    expect(path_after(edit("a.md"), swap)).toBe("b.md");
    expect(path_after(edit("b.md"), swap)).toBe("a.md");
  });

  it.each(["applied", "rejected", "reverted"] as const)(
    "leaves a proposal that is %s",
    (status) => {
      const proposal = { ...edit("a.md"), status };

      expect(follow_moves(proposal, [{ from: "a.md", to: "b.md" }])).toBe(
        proposal,
      );
    },
  );

  it("returns the same object when the move is about another note", () => {
    const proposal = edit("a.md");

    expect(follow_moves(proposal, [{ from: "A.md", to: "b.md" }])).toBe(
      proposal,
    );
  });

  it("keeps the review state and stays valid", () => {
    const proposal: Proposal = {
      ...edit("a.md"),
      status: "stale",
      stale_reason: "changed",
    };

    const moved = follow_moves(proposal, [{ from: "a.md", to: "x/b.md" }]);

    expect(moved).toEqual({
      ...proposal,
      target: { kind: "note", note_path: "x/b.md" },
    });
  });

  it("leaves an operation when the note goes to a hidden folder", () => {
    const proposal = edit("a.md");

    expect(follow_moves(proposal, [{ from: "a.md", to: ".old/a.md" }])).toBe(
      proposal,
    );
  });

  it("moves the destination of a proposed rename with its folder", () => {
    const moved = follow_moves(rename("docs/a.md", "docs/b.md"), [
      { from: "docs", to: "papers" },
    ]);
    if (!moved) throw new Error("expected a proposal");

    expect(proposal_path(moved.target)).toBe("papers/a.md");
    expect(moved.operations).toMatchObject([{ to_path: "papers/b.md" }]);
    expect(moved.hunks[0]?.header).toBe("Rename to papers/b.md");
    expect(() => {
      validate_edit_operations(moved);
    }).not.toThrow();
  });

  it("keeps the destination when only the note moves", () => {
    const moved = follow_moves(rename("docs/a.md", "docs/b.md"), [
      { from: "docs/a.md", to: "c.md" },
    ]);

    expect(moved?.target).toEqual({ kind: "note", note_path: "c.md" });
    expect(moved?.operations).toMatchObject([{ to_path: "docs/b.md" }]);
  });

  it("does not follow another note that leaves the wanted name", () => {
    const proposal = rename("a.md", "b.md");

    expect(follow_moves(proposal, [{ from: "b.md", to: "c.md" }])).toBe(
      proposal,
    );
  });

  it("ends a proposed rename that the user already made", () => {
    expect(
      follow_moves(rename("a.md", "b.md"), [{ from: "a.md", to: "b.md" }]),
    ).toBeNull();
  });
});
