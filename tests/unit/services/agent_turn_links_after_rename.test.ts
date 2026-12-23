import { describe, expect, it } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import {
  ProposalApplyService,
  ProposalRevertService,
} from "$lib/features/assistant";
import type { ProposalMutation } from "$lib/features/assistant/types/edit_operation";
import {
  create,
  remove,
  rename,
  rename_and_repair,
  rewrite_bare_links,
  run_turn,
  update,
} from "../helpers/agent_turn_harness";

type Turn = Awaited<ReturnType<typeof run_turn>>;

const FILES = { "c.md": "one\n[[old]]\n", "old.md": "body\n" };
const EDITED = "ONE\n[[old]]\n";
const EDIT_AND_RENAME = [
  update("c.md", EDITED),
  rename_and_repair("old.md", "new.md"),
];

function changed_lines(turn: Turn): string[] {
  return turn.proposals.pending.flatMap((proposal) =>
    proposal.hunks.flatMap((hunk) =>
      hunk.lines
        .filter((line) => line.kind !== "context")
        .map((line) => `${line.kind} ${line.content}`),
    ),
  );
}

// The review of a finished turn, over the disk that the turn left.
function review(turn: Turn, anchor: Record<string, string>) {
  const { proposals } = turn;
  const disk = new Map(Object.entries(turn.files));
  const ops = new OpStore();
  const notes = {
    read_note: (path: string) => Promise.resolve(disk.get(path) ?? null),
    write_note: (path: string, content: string) => {
      disk.set(path, content);
      return Promise.resolve();
    },
  };
  const mutations = {
    current_vault: () => "vault",
    prepare_rename: () => Promise.reject(new Error("not used")),
    // As in proposal_mutations.rs: a note that equals the checkpoint is left out.
    anchor_mutations: (paths: string[]) =>
      Promise.resolve(
        paths
          .map((path) => ({
            path,
            before: disk.get(path) ?? null,
            after: anchor[path] ?? null,
          }))
          .filter(({ before, after }) => before !== after),
      ),
    apply_mutations: (items: ProposalMutation[]) => {
      for (const { path, after } of items) {
        if (after === null) disk.delete(path);
        else disk.set(path, after);
      }
      return Promise.resolve();
    },
  };
  const checkpoint = {
    create_checkpoint: () => Promise.resolve("created" as const),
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
      get_file_at_commit: (path) =>
        anchor[path] === undefined
          ? Promise.reject(new Error("file not found at commit"))
          : Promise.resolve(anchor[path]),
    },
  });
  const ids = proposals.pending.map((proposal) => proposal.id);
  const turn_id = proposals.pending[0]?.origin.run_id ?? "";
  return {
    disk,
    accept: async () => {
      expect((await apply.apply_batch(ids)).applied).toEqual(ids);
    },
    reject: () => apply.reject_batch(ids),
    revert: (confirmed = false) => revert.revert_turn(turn_id, { confirmed }),
  };
}

describe("a note that links to a note that the same turn renamed", () => {
  it.each([
    ["before the rename", EDIT_AND_RENAME],
    [
      "after the rename",
      [rename_and_repair("old.md", "new.md"), update("c.md", "ONE\n[[new]]\n")],
    ],
    [
      "after the rename, with the old link again",
      [rename_and_repair("old.md", "new.md"), update("c.md", EDITED)],
    ],
    [
      "before a rename that did not repair the link",
      [update("c.md", EDITED), rename("old.md", "new.md")],
    ],
  ])("has the new link in each state (edit %s)", async (_case, steps) => {
    const turn = await run_turn(FILES, steps);

    expect(turn.files["c.md"]).toBe("one\n[[new]]\n");
    expect(changed_lines(turn)).toEqual(["del one", "add ONE"]);

    const h = review(turn, FILES);
    await h.accept();
    expect(h.disk.get("c.md")).toBe("ONE\n[[new]]\n");

    expect((await h.revert()).status).toBe("reverted");
    expect(h.disk.get("c.md")).toBe("one\n[[new]]\n");
    expect(h.disk.get("new.md")).toBe("body\n");
  });

  it("keeps the new link after a reject", async () => {
    const h = review(await run_turn(FILES, EDIT_AND_RENAME), FILES);

    await h.reject();

    expect(h.disk.get("c.md")).toBe("one\n[[new]]\n");
  });

  it("asks before a revert over an edit of the user, and then keeps the new link", async () => {
    const h = review(await run_turn(FILES, EDIT_AND_RENAME), FILES);
    await h.accept();
    h.disk.set("c.md", "ONE\n[[new]]\nmine\n");

    expect(await h.revert()).toMatchObject({
      status: "needs_confirmation",
      edited_note_paths: ["c.md"],
    });
    expect((await h.revert(true)).status).toBe("reverted");
    expect(h.disk.get("c.md")).toBe("one\n[[new]]\n");
  });

  it("keeps the new link in a revert when the accept wrote nothing", async () => {
    const turn = await run_turn(FILES, EDIT_AND_RENAME);
    const h = review(turn, FILES);
    h.disk.set("c.md", "ONE\n[[new]]\n");
    for (const proposal of turn.proposals.pending) {
      turn.proposals.set_status(proposal.id, "applied");
    }

    await h.revert(true);

    expect(h.disk.get("c.md")).toBe("one\n[[new]]\n");
  });

  it("shows the removal of the link as an edit of the new link", async () => {
    const turn = await run_turn(FILES, [
      update("c.md", "one\n"),
      rename_and_repair("old.md", "new.md"),
    ]);

    expect(turn.files["c.md"]).toBe("one\n[[new]]\n");
    expect(changed_lines(turn)).toEqual(["del [[new]]"]);
  });

  it("proposes nothing when only the link is different", async () => {
    const turn = await run_turn(FILES, [
      rename_and_repair("old.md", "new.md"),
      update("c.md", "one\n[[old]]\n"),
    ]);

    expect(turn.files["c.md"]).toBe("one\n[[new]]\n");
    expect(turn.proposals.pending).toEqual([]);
  });

  it("reports no failure for a note that the turn created and deleted", async () => {
    const turn = await run_turn(FILES, [
      ...EDIT_AND_RENAME,
      create("x.md", "draft\n"),
      remove("x.md"),
    ]);

    expect(turn.files).toEqual({
      "c.md": "one\n[[new]]\n",
      "new.md": "body\n",
    });
    expect(turn.notice).not.toContain("x.md");
  });

  it("follows a chain of renames", async () => {
    const turn = await run_turn(FILES, [
      update("c.md", EDITED),
      rename_and_repair("old.md", "mid.md"),
      rename_and_repair("mid.md", "new.md"),
    ]);

    expect(turn.files["c.md"]).toBe("one\n[[new]]\n");
    expect(changed_lines(turn)).toEqual(["del one", "add ONE"]);
  });

  it("follows a swap of two names one time", async () => {
    const files = {
      "a.md": "text a\n",
      "b.md": "text b\n",
      "c.md": "one\n[[a|first]] [[b|second]]\n",
    };
    const swapped = "[[b|first]] [[a|second]]\n";
    const turn = await run_turn(files, [
      update("c.md", files["c.md"].replace("one", "ONE")),
      rename_and_repair("a.md", "tmp.md"),
      rename_and_repair("b.md", "a.md"),
      rename_and_repair("tmp.md", "b.md"),
    ]);

    expect(turn.files).toEqual({
      "a.md": "text b\n",
      "b.md": "text a\n",
      "c.md": `one\n${swapped}`,
    });
    expect(changed_lines(turn)).toEqual(["del one", "add ONE"]);

    const h = review(turn, files);
    await h.accept();
    expect(h.disk.get("c.md")).toBe(`ONE\n${swapped}`);
    await h.revert();
    expect(h.disk.get("c.md")).toBe(`one\n${swapped}`);
  });

  it("reverts an edit of a swapped note to its own text", async () => {
    const files = { "a.md": "text a\n", "b.md": "text b\n" };
    const turn = await run_turn(files, [
      rename_and_repair("a.md", "tmp.md"),
      rename_and_repair("b.md", "a.md"),
      rename_and_repair("tmp.md", "b.md"),
      update("b.md", "TEXT A\n"),
    ]);
    const h = review(turn, files);
    await h.accept();
    expect(h.disk.get("b.md")).toBe("TEXT A\n");

    await h.revert();

    expect(Object.fromEntries(h.disk)).toEqual({
      "a.md": "text b\n",
      "b.md": "text a\n",
    });
  });

  it.each([
    ["different", "draft\n"],
    ["the same", "body\n"],
  ])(
    "leaves a link to a new note at the old path as the agent wrote it (%s text)",
    async (_case, text) => {
      const turn = await run_turn(FILES, [
        rename_and_repair("old.md", "new.md"),
        create("old.md", text),
        update("c.md", "one\n[[new]]\n[[old]]\n"),
      ]);

      expect(turn.files["c.md"]).toBe("one\n[[new]]\n");
      expect(changed_lines(turn)).toEqual(["add [[old]]"]);
    },
  );

  it("has the new link when it is renamed too", async () => {
    const turn = await run_turn(FILES, [
      update("c.md", EDITED),
      rename_and_repair("old.md", "new.md"),
      rename_and_repair("c.md", "d.md"),
    ]);

    expect(turn.files["d.md"]).toBe("one\n[[new]]\n");
    expect(changed_lines(turn)).toEqual(["del one", "add ONE"]);
    const h = review(turn, FILES);
    await h.accept();
    await h.revert();
    expect(h.disk.get("d.md")).toBe("one\n[[new]]\n");
  });

  it("has the new link when an unapproved delete of it is undone", async () => {
    const turn = await run_turn(
      FILES,
      [rename_and_repair("old.md", "new.md"), remove("c.md")],
      true,
    );

    expect(turn.files["c.md"]).toBe("one\n[[new]]\n");
    expect(turn.notice).toContain("restored from the checkpoint");
  });

  it("keeps the old link when the rename does not stand", async () => {
    const turn = await run_turn(
      FILES,
      [
        update("c.md", EDITED),
        rename_and_repair("old.md", "new.md"),
        remove("new.md"),
      ],
      true,
    );

    expect(turn.files).toEqual(FILES);
  });

  it("keeps CRLF", async () => {
    const files = { "c.md": "one\r\n[[old]]\r\n", "old.md": "body\r\n" };
    const turn = await run_turn(files, [
      update("c.md", "ONE\r\n[[old]]\r\n"),
      rename_and_repair("old.md", "new.md"),
    ]);

    expect(turn.files["c.md"]).toBe("one\r\n[[new]]\r\n");
    const h = review(turn, files);
    await h.accept();
    expect(h.disk.get("c.md")).toBe("ONE\r\n[[new]]\r\n");
  });

  it("keeps the text of the user, with the new link", async () => {
    const turn = await run_turn(FILES, [
      update("c.md", EDITED),
      {
        ...rename("old.md", "new.md"),
        run: (disk) => {
          disk.move("old.md", "new.md");
          disk.set("c.md", "ONE\n[[new]]\nmine\n");
        },
      },
    ]);

    expect(turn.files["c.md"]).toBe("ONE\n[[new]]\nmine\n");
    expect(turn.proposals.pending).toEqual([]);
    expect(turn.notice).toContain("your version was kept");
  });

  it("stays as the agent left it when the links cannot be rewritten", async () => {
    const turn = await run_turn(FILES, EDIT_AND_RENAME, false, "acp", () =>
      Promise.reject(new Error("index is locked")),
    );

    expect(turn.files["c.md"]).toBe("ONE\n[[new]]\n");
    expect(turn.proposals.pending).toEqual([]);
    expect(turn.notice).toContain("c.md");
  });

  it("writes and proposes nothing when the vault changes during the rewrite", async () => {
    let calls = 0;
    const turn = await run_turn(
      FILES,
      EDIT_AND_RENAME,
      false,
      "acp",
      (text, target_map, vault) => {
        calls += 1;
        vault.clear();
        return Promise.resolve(rewrite_bare_links(text, target_map));
      },
    );

    expect(calls).toBeGreaterThan(0);
    expect(turn.files["c.md"]).toBe("ONE\n[[new]]\n");
    expect(turn.proposals.pending).toEqual([]);
  });
});
