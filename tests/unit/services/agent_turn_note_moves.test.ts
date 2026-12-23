import { describe, expect, it } from "vitest";
import {
  create,
  remove,
  rename,
  run_turn,
  update,
} from "../helpers/agent_turn_harness";

describe("notes an agent renamed or deleted during a turn", () => {
  it.each([false, true])(
    "keeps a rename and leaves one note (auto-approve: %s)",
    async (auto_approve) => {
      const turn = await run_turn(
        { "old.md": "body\n" },
        [rename("old.md", "new.md")],
        auto_approve,
      );

      expect(turn.files).toEqual({ "new.md": "body\n" });
      expect(turn.notice).toContain("old.md → new.md");
      expect(turn.notice).not.toContain("restored from the checkpoint");
    },
  );

  it("keeps a rename made by the native agent, which reports bare tool names", async () => {
    const turn = await run_turn({ "old.md": "body\n" }, [
      rename("old.md", "new.md", { tool: "rename_note" }),
    ]);

    expect(turn.files).toEqual({ "new.md": "body\n" });
  });

  it("keeps an approved delete", async () => {
    const turn = await run_turn({ "a.md": "body\n" }, [remove("a.md")]);

    expect(turn.files).toEqual({});
    expect(turn.notice).toContain("Deleted with your approval");
    expect(turn.notice).toContain("a.md");
  });

  it("restores a delete that ran under auto-approve", async () => {
    const turn = await run_turn({ "a.md": "body\n" }, [remove("a.md")], true);

    expect(turn.files).toEqual({ "a.md": "body\n" });
    expect(turn.notice).toContain("restored from the checkpoint: a.md");
  });

  it.each([
    ["acp", "mcp__carbide__delete_note"],
    ["native", "delete_note"],
  ] as const)(
    "restores a delete whose prompt was answered by turning auto-approve on (%s)",
    async (backend, tool) => {
      const turn = await run_turn(
        { "a.md": "body\n", "b.md": "body\n" },
        [
          remove("a.md"),
          remove("b.md", {
            tool,
            consent: "flipped",
            before_end: (chat) => {
              chat.set_auto_approve(true);
            },
          }),
        ],
        false,
        backend,
      );

      expect(turn.files).toEqual({ "b.md": "body\n" });
    },
  );

  it("keeps only the delete made after auto-approve was turned off", async () => {
    const turn = await run_turn(
      { "a.md": "body\n", "b.md": "body\n" },
      [
        remove("a.md"),
        update("c.md", "new\n"),
        {
          ...remove("b.md", { consent: "answered" }),
          before_end: (chat) => {
            chat.set_auto_approve(false);
          },
        },
      ],
      true,
    );

    expect(turn.files).toEqual({ "a.md": "body\n", "c.md": "new\n" });
  });

  it("restores a delete that no prompt allowed after the switch shows off", async () => {
    const turn = await run_turn(
      { "a.md": "body\n" },
      [
        remove("a.md", {
          before_end: (chat) => {
            chat.set_auto_approve(false);
          },
        }),
      ],
      true,
    );

    expect(turn.files).toEqual({ "a.md": "body\n" });
    expect(turn.notice).not.toContain("with your approval");
    expect(turn.notice).toContain("restored from the checkpoint: a.md");
  });

  it("keeps a delete the user answered before turning auto-approve on", async () => {
    const turn = await run_turn({ "a.md": "body\n" }, [
      remove("a.md"),
      update("b.md", "new\n"),
      {
        ...update("c.md", "new\n"),
        before_end: (chat) => {
          chat.set_auto_approve(true);
        },
      },
    ]);

    expect(turn.files["a.md"]).toBeUndefined();
    expect(turn.notice).toContain("Deleted with your approval");
  });

  it("restores both notes when a rename lands on an unapproved delete", async () => {
    const turn = await run_turn(
      { "a.md": "old text\n", "b.md": "body\n" },
      [remove("a.md"), rename("b.md", "a.md")],
      true,
    );

    expect(turn.files).toEqual({ "a.md": "old text\n", "b.md": "body\n" });
    expect(turn.notice).not.toContain("→");
    expect(turn.proposals.pending.map((p) => p.target)).toEqual([
      { kind: "note", note_path: "a.md" },
    ]);
  });

  it("keeps a rename onto a path the agent created and deleted", async () => {
    const turn = await run_turn(
      { "b.md": "body\n" },
      [create("x.md", "draft\n"), remove("x.md"), rename("b.md", "x.md")],
      true,
    );

    expect(turn.files).toEqual({ "x.md": "body\n" });
    expect(turn.notice).toContain("b.md → x.md");
    expect(turn.notice).not.toContain("restored from the checkpoint");
  });

  it("restores both notes when the agent overwrote the target before it deleted it", async () => {
    const turn = await run_turn(
      { "x.md": "old text\n", "b.md": "body\n" },
      [create("x.md", "draft\n"), remove("x.md"), rename("b.md", "x.md")],
      true,
    );

    expect(turn.files).toEqual({ "x.md": "old text\n", "b.md": "body\n" });
    expect(turn.notice).not.toContain("→");
  });

  it("restores the source when the replaced note had the same text", async () => {
    const turn = await run_turn(
      { "a.md": "body\n", "b.md": "body\n" },
      [remove("a.md"), rename("b.md", "a.md")],
      true,
    );

    expect(turn.files).toEqual({ "a.md": "body\n", "b.md": "body\n" });
    expect(turn.notice).not.toContain("→");
  });

  it("restores the replaced note when the rename chain starts elsewhere", async () => {
    const turn = await run_turn(
      { "a.md": "old text\n", "b.md": "body\n" },
      [remove("a.md"), rename("b.md", "t.md"), rename("t.md", "a.md")],
      true,
    );

    expect(turn.files).toMatchObject({
      "a.md": "old text\n",
      "b.md": "body\n",
    });
  });

  it("keeps a rename that only passed through the deleted path", async () => {
    const turn = await run_turn(
      { "a.md": "old text\n", "b.md": "body\n" },
      [remove("a.md"), rename("b.md", "a.md"), rename("a.md", "c.md")],
      true,
    );

    expect(turn.files).toEqual({ "a.md": "old text\n", "c.md": "body\n" });
    expect(turn.notice).toContain("b.md → c.md");
  });

  it.each([
    ["before", "unasked", "answered"],
    ["after", "answered", "unasked"],
  ] as const)(
    "restores a note deleted without approval %s an approved delete of its path",
    async (_case, first, second) => {
      const turn = await run_turn({ "a.md": "old text\n" }, [
        remove("a.md", { consent: first }),
        update("a.md", "replacement\n"),
        remove("a.md", { consent: second }),
      ]);

      expect(turn.files).toEqual({ "a.md": "old text\n" });
    },
  );

  it("keeps a rename onto a note the user agreed to delete", async () => {
    const turn = await run_turn({ "a.md": "old text\n", "b.md": "body\n" }, [
      remove("a.md"),
      rename("b.md", "a.md"),
    ]);

    expect(turn.files).toEqual({ "a.md": "body\n" });
    expect(turn.notice).toContain("b.md → a.md");
  });

  it("reports a chain of renames as one rename", async () => {
    const turn = await run_turn({ "a.md": "body\n" }, [
      rename("a.md", "b.md"),
      rename("b.md", "c.md"),
    ]);

    expect(turn.files).toEqual({ "c.md": "body\n" });
    expect(turn.notice).toContain("a.md → c.md");
    expect(turn.notice).not.toContain("b.md");
  });

  it("restores the original when the renamed note was deleted without approval", async () => {
    const turn = await run_turn(
      { "a.md": "body\n" },
      [rename("a.md", "b.md"), remove("b.md")],
      true,
    );

    expect(turn.files).toEqual({ "a.md": "body\n" });
    expect(turn.notice).not.toContain("→");
  });

  it("keeps the approved delete of a renamed note", async () => {
    const turn = await run_turn({ "a.md": "body\n" }, [
      rename("a.md", "b.md"),
      remove("b.md"),
    ]);

    expect(turn.files).toEqual({});
  });

  it("does not roll back a new note written at the old path of a rename", async () => {
    const turn = await run_turn({ "a.md": "body\n" }, [
      rename("a.md", "b.md"),
      update("a.md", "a different note\n"),
    ]);

    expect(turn.files).toEqual({
      "a.md": "a different note\n",
      "b.md": "body\n",
    });
    expect(turn.proposals.pending).toEqual([]);
    expect(turn.notice).toContain("Created, left on disk");
  });

  it("treats a rename and its reverse as no rename", async () => {
    const turn = await run_turn({ "a.md": "body\n" }, [
      rename("a.md", "b.md"),
      rename("b.md", "a.md"),
      update("a.md", "edited\n"),
    ]);

    expect(turn.files).toEqual({ "a.md": "body\n" });
    expect(turn.proposals.pending).toHaveLength(1);
    expect(turn.notice).toBe("");
  });

  it("still queues the edits of other notes in the same turn", async () => {
    const turn = await run_turn({ "a.md": "body\n", "b.md": "text\n" }, [
      rename("a.md", "c.md"),
      update("b.md", "TEXT\n"),
    ]);

    expect(turn.files).toEqual({ "b.md": "text\n", "c.md": "body\n" });
    expect(turn.proposals.pending.map((p) => p.target)).toEqual([
      { kind: "note", note_path: "b.md" },
    ]);
  });

  it("does not report a rename that failed", async () => {
    const turn = await run_turn({ "a.md": "body\n" }, [
      rename("a.md", "b.md", { ok: false }),
    ]);

    expect(turn.files).toEqual({ "a.md": "body\n" });
    expect(turn.notice).toBe("");
  });
});
