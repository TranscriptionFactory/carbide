import { describe, expect, it } from "vitest";
import { apply_edit_operations } from "$lib/features/assistant/domain/edit_operations";
import type { AssistantProposalStore } from "$lib/features/assistant";
import {
  create,
  type Disk,
  remove,
  rename,
  run_turn,
  type Step,
  update,
} from "../helpers/agent_turn_harness";
import { require_fixture } from "../helpers/require_fixture";

function accept_all(
  files: Record<string, string>,
  proposals: AssistantProposalStore,
): Record<string, string> {
  const accepted = { ...files };
  for (const proposal of proposals.pending) {
    if (proposal.target.kind !== "note") throw new Error("expected a note");
    const path = proposal.target.note_path;
    const result = apply_edit_operations(
      proposal,
      require_fixture(accepted[path]),
    );
    expect(result.conflict).toBeNull();
    accepted[path] = result.content;
  }
  return accepted;
}

function proposed_paths(proposals: AssistantProposalStore): string[] {
  return proposals.pending.map((proposal) =>
    proposal.target.kind === "note" ? proposal.target.note_path : "",
  );
}

// What rename_note_and_update_links does to a note that links to the renamed one.
function rename_with_repair(
  from: string,
  to: string,
  repaired: Record<string, string>,
  extra: Partial<Step> = {},
): Step {
  return {
    ...rename(from, to),
    run: (disk: Disk) => {
      disk.move(from, to);
      for (const [path, text] of Object.entries(repaired)) disk.set(path, text);
    },
    ...extra,
  };
}

const LONG = Array.from({ length: 12 }, (_, i) => `line ${String(i)}\n`).join(
  "",
);

describe("an agent edit to a note that the turn renamed", () => {
  it.each([
    [
      "before",
      [update("old.md", "one\nTWO\n"), rename("old.md", "new.md")],
    ] as const,
    [
      "after",
      [rename("old.md", "new.md"), update("new.md", "one\nTWO\n")],
    ] as const,
  ])("becomes a proposal on the new name (edit %s)", async (_case, steps) => {
    const turn = await run_turn({ "old.md": "one\ntwo\n" }, [...steps]);

    expect(turn.files).toEqual({ "new.md": "one\ntwo\n" });
    expect(proposed_paths(turn.proposals)).toEqual(["new.md"]);
    expect(accept_all(turn.files, turn.proposals)).toEqual({
      "new.md": "one\nTWO\n",
    });
    expect(turn.notice).toContain("old.md → new.md");
  });

  it("follows a chain of renames", async () => {
    const turn = await run_turn({ "a.md": "text\n" }, [
      rename("a.md", "b.md"),
      update("b.md", "TEXT\n"),
      rename("b.md", "c.md"),
    ]);

    expect(turn.files).toEqual({ "c.md": "text\n" });
    expect(accept_all(turn.files, turn.proposals)).toEqual({
      "c.md": "TEXT\n",
    });
  });

  it("gives each separate change its own hunk", async () => {
    const turn = await run_turn({ "a.md": LONG }, [
      rename("a.md", "b.md"),
      update(
        "b.md",
        LONG.replace("line 1\n", "LINE 1\n").replace("line 10\n", "LINE 10\n"),
      ),
    ]);

    expect(turn.proposals.pending[0]?.hunks).toHaveLength(2);
    expect(accept_all(turn.files, turn.proposals)["b.md"]).toContain("LINE 10");
  });

  it("keeps CRLF, and proposes no change of line ends alone", async () => {
    const turn = await run_turn({ "a.md": "one\r\ntwo\r\n", "x.md": "x\r\n" }, [
      rename("a.md", "b.md"),
      update("b.md", "one\nTWO\n"),
      rename("x.md", "y.md"),
      update("y.md", "x\n"),
    ]);

    expect(proposed_paths(turn.proposals)).toEqual(["b.md"]);
    expect(accept_all(turn.files, turn.proposals)["b.md"]).toBe(
      "one\r\nTWO\r\n",
    );
  });

  it("keeps a missing last line end", async () => {
    const turn = await run_turn({ "a.md": "one\ntwo" }, [
      rename("a.md", "b.md"),
      update("b.md", "one\nthree"),
    ]);

    expect(accept_all(turn.files, turn.proposals)["b.md"]).toBe("one\nthree");
  });

  it("proposes against the old text when the rename replaced another note", async () => {
    const turn = await run_turn(
      { "a.md": "replaced\nshared\n", "b.md": "one\ntwo\n" },
      [
        remove("a.md"),
        rename("b.md", "a.md"),
        update("a.md", "replaced\ntwo\nthree\n"),
      ],
    );

    expect(turn.files).toEqual({ "a.md": "one\ntwo\n" });
    expect(accept_all(turn.files, turn.proposals)).toEqual({
      "a.md": "replaced\ntwo\nthree\n",
    });
  });

  it("proposes nothing for a rename with no edit", async () => {
    const turn = await run_turn({ "a.md": "[[a]]\n" }, [
      rename_with_repair("a.md", "b.md", { "b.md": "[[b]]\n" }),
    ]);

    expect(turn.files).toEqual({ "b.md": "[[b]]\n" });
    expect(turn.proposals.pending).toEqual([]);
  });

  it("keeps an edit that the user made to the renamed note", async () => {
    const turn = await run_turn({ "a.md": "text\n" }, [
      update("a.md", "TEXT\n"),
      rename_with_repair("a.md", "b.md", { "b.md": "TEXT\nmine\n" }),
    ]);

    expect(turn.files).toEqual({ "b.md": "TEXT\nmine\n" });
    expect(turn.proposals.pending).toEqual([]);
    expect(turn.notice).toContain("your version was kept");
  });

  it("leaves a note that the turn created and renamed on disk", async () => {
    const turn = await run_turn({}, [
      create("x.md", "draft\n"),
      rename("x.md", "y.md"),
      update("y.md", "final\n"),
    ]);

    expect(turn.files).toEqual({ "y.md": "final\n" });
    expect(turn.proposals.pending).toEqual([]);
    expect(turn.notice).not.toContain("Could not be rolled back");
  });
});

describe("a new note at the old path of a rename", () => {
  it("does not drop the rename when it is deleted without a prompt", async () => {
    const turn = await run_turn(
      { "a.md": "body\n" },
      [rename("a.md", "c.md"), create("a.md", "draft\n"), remove("a.md")],
      true,
    );

    expect(turn.files).toEqual({ "c.md": "body\n" });
    expect(turn.notice).toContain("a.md → c.md");
    expect(turn.notice).not.toContain("restored from the checkpoint");
  });

  it("does not take over the rename when it is renamed too", async () => {
    const turn = await run_turn({ "a.md": "body\n" }, [
      rename("a.md", "c.md"),
      create("a.md", "draft\n"),
      rename("a.md", "d.md"),
      update("d.md", "other\n"),
    ]);

    expect(turn.files).toEqual({ "c.md": "body\n", "d.md": "other\n" });
    expect(turn.proposals.pending).toEqual([]);
    expect(turn.notice).toContain("a.md → c.md");
    expect(turn.notice).not.toContain("a.md → d.md");
  });

  it("still restores the original when the renamed note is deleted too", async () => {
    const turn = await run_turn(
      { "a.md": "body\n" },
      [
        rename("a.md", "c.md"),
        create("a.md", "draft\n"),
        remove("a.md"),
        remove("c.md"),
      ],
      true,
    );

    expect(turn.files).toEqual({ "a.md": "body\n" });
  });
});

describe("an edited note whose links a later rename repairs", () => {
  const files = { "c.md": "one\n[[old]]\n", "old.md": "body\n" };

  it("becomes a proposal", async () => {
    const turn = await run_turn(files, [
      update("c.md", "ONE\n[[old]]\n"),
      rename_with_repair("old.md", "new.md", { "c.md": "ONE\n[[new]]\n" }),
    ]);

    expect(proposed_paths(turn.proposals)).toEqual(["c.md"]);
    expect(turn.notice).not.toContain("your version was kept");
    expect(accept_all(turn.files, turn.proposals)["c.md"]).toBe(
      "ONE\n[[new]]\n",
    );
  });

  it("becomes a proposal after two renames", async () => {
    const turn = await run_turn(files, [
      update("c.md", "ONE\n[[old]]\n"),
      rename_with_repair("old.md", "mid.md", { "c.md": "ONE\n[[mid]]\n" }),
      rename_with_repair("mid.md", "new.md", { "c.md": "ONE\n[[new]]\n" }),
    ]);

    expect(proposed_paths(turn.proposals)).toEqual(["c.md"]);
  });

  it("stays on disk when the user edited it before the repair", async () => {
    const turn = await run_turn(files, [
      update("c.md", "ONE\n[[old]]\n"),
      rename_with_repair("old.md", "new.md", {
        "c.md": "ONE\nmine\n[[new]]\n",
      }),
    ]);

    expect(turn.files["c.md"]).toBe("ONE\nmine\n[[new]]\n");
    expect(turn.proposals.pending).toEqual([]);
    expect(turn.notice).toContain("your version was kept");
  });

  it("stays on disk when the user edited it before a second repair", async () => {
    const turn = await run_turn(files, [
      update("c.md", "ONE\n[[old]]\n"),
      rename_with_repair("old.md", "mid.md", {
        "c.md": "ONE\nmine\n[[mid]]\n",
      }),
      rename_with_repair("mid.md", "new.md", {
        "c.md": "ONE\nmine\n[[new]]\n",
      }),
    ]);

    expect(turn.files["c.md"]).toBe("ONE\nmine\n[[new]]\n");
  });
});

describe("an agent edit that changes part of a surrogate pair", () => {
  it.each([
    ["the second half", "a 😀 b\n", "a 😁 b\n"],
    ["the first half", "a \u{1F600} b\n", "a \u{1FA00} b\n"],
    ["one of two emoji", "😀😀\n", "😀😁\n"],
    ["an emoji added next to its twin", "😀\n", "😀😀\n"],
    ["an emoji removed next to its twin", "😀😀\n", "😀\n"],
  ])("can be accepted: %s", async (_case, before, after) => {
    const turn = await run_turn({ "a.md": before }, [update("a.md", after)]);

    expect(turn.files).toEqual({ "a.md": before });
    expect(accept_all(turn.files, turn.proposals)).toEqual({ "a.md": after });
  });
});

describe("the changed files of an agent turn", () => {
  it("lists no note whose edit was denied or refused", async () => {
    const turn = await run_turn({ "a.md": "a\n", "b.md": "b\n" }, [
      { ...update("a.md", "A\n"), ok: false },
      update("b.md", "B\n"),
    ]);

    expect(turn.chat.active?.changed_files).toEqual(["b.md"]);
  });
});
