import { describe, expect, it } from "vitest";
import {
  proposal_path,
  type Proposal,
} from "$lib/features/assistant/types/proposal";
import { compute_note_revision } from "$lib/features/assistant/domain/note_revision";
import { AgentProposalService } from "$lib/features/assistant/application/agent_proposal_service";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import {
  create,
  diff_against,
  remove,
  rename,
  run_turn,
  type Step,
  update,
} from "../helpers/agent_turn_harness";
import { make_proposal } from "../helpers/assistant_proposal_fixtures";

const earlier = (id: string, note_path: string): Proposal =>
  make_proposal({ id, target: { kind: "note", note_path } });

async function paths_after_turn(
  files: Record<string, string>,
  steps: Step[],
  queued: Proposal[],
  has_repo = true,
) {
  const { proposals } = await run_turn(
    files,
    steps,
    false,
    "acp",
    undefined,
    has_repo,
    queued,
  );
  return queued.map(({ id }) => {
    const proposal = proposals.get(id);
    return proposal && proposal_path(proposal.target);
  });
}

describe("a pending proposal of an earlier turn when the agent renames its note", () => {
  it.each([
    ["with a checkpoint", true],
    ["with no repository", false],
  ])("follows the note %s", async (_case, has_repo) => {
    expect(
      await paths_after_turn(
        { "a.md": "one\n", "x.md": "x\n" },
        [rename("a.md", "b.md")],
        [earlier("p", "a.md"), earlier("other", "x.md")],
        has_repo,
      ),
    ).toEqual(["b.md", "x.md"]);
  });

  it("follows a swap of two notes", async () => {
    expect(
      await paths_after_turn(
        { "a.md": "one\n", "b.md": "two\n" },
        [
          rename("a.md", "t.md"),
          rename("b.md", "a.md"),
          rename("t.md", "b.md"),
        ],
        [earlier("p", "a.md"), earlier("q", "b.md")],
      ),
    ).toEqual(["b.md", "a.md"]);
  });

  it("does not stay with a new note at the old name", async () => {
    expect(
      await paths_after_turn(
        { "a.md": "one\n" },
        [rename("a.md", "b.md"), create("a.md", "new\n")],
        [earlier("p", "a.md")],
      ),
    ).toEqual(["b.md"]);
  });

  it("stays when the rename does not stand", async () => {
    expect(
      await paths_after_turn(
        { "a.md": "one\n" },
        [rename("a.md", "b.md"), remove("b.md", { consent: "flipped" })],
        [earlier("p", "a.md")],
      ),
    ).toEqual(["a.md"]);
  });

  it.each([
    ["with a checkpoint", true],
    ["with no repository", false],
  ])("stays with a note that the agent deleted %s", async (_case, has_repo) => {
    const { proposals } = await run_turn(
      { "a.md": "one\n", "x.md": "x\n" },
      [remove("a.md"), rename("x.md", "a.md")],
      false,
      "acp",
      undefined,
      has_repo,
      [earlier("deleted", "a.md"), earlier("mover", "x.md")],
    );
    expect(
      proposals.proposals.map((p) => [p.id, proposal_path(p.target), p.status]),
    ).toEqual([
      ["deleted", "a.md", "stale"],
      ["mover", "a.md", "pending"],
    ]);
  });

  it.each([
    ["with a checkpoint", true],
    ["with no repository", false],
  ])("is missing after an approved delete %s", async (_case, has_repo) => {
    const { proposals } = await run_turn(
      { "a.md": "one\n" },
      [remove("a.md")],
      false,
      "acp",
      undefined,
      has_repo,
      [earlier("p", "a.md")],
    );
    expect(proposals.get("p")?.stale_reason).toBe("missing");
  });

  it("does not move the proposal that the same turn made for the new name", async () => {
    const { proposals } = await run_turn({ "a.md": "one\n", "b.md": "two\n" }, [
      rename("a.md", "t.md"),
      rename("b.md", "a.md"),
      rename("t.md", "b.md"),
      update("b.md", "ONE\n"),
    ]);

    expect(
      proposals.pending.map((proposal) => proposal_path(proposal.target)),
    ).toEqual(["b.md"]);
  });
});

describe("a proposal that another chat makes while the turn still runs", () => {
  const make_proposal_at = (note_path: string): Step => ({
    tool: "mcp__carbide__read_note",
    paths: [],
    mutating: false,
    consent: "unasked",
    before_end: (_chat, proposals) => {
      proposals.add(earlier("p", note_path));
    },
  });

  async function row_after(files: Record<string, string>, steps: Step[]) {
    const rows = [];
    for (const has_repo of [true, false]) {
      const { proposals } = await run_turn(
        files,
        steps,
        false,
        "acp",
        undefined,
        has_repo,
      );
      const proposal = proposals.get("p");
      rows.push(proposal && [proposal_path(proposal.target), proposal.status]);
    }
    return rows;
  }
  const both = (path: string, status: string) => [
    [path, status],
    [path, status],
  ];

  it("stays pending on a note that the agent renamed before", async () => {
    expect(
      await row_after({ "a.md": "one\n" }, [
        rename("a.md", "b.md"),
        make_proposal_at("b.md"),
      ]),
    ).toEqual(both("b.md", "pending"));
  });

  it("follows only the renames that came after it", async () => {
    expect(
      await row_after({ "a.md": "one\n" }, [
        rename("a.md", "t.md"),
        make_proposal_at("t.md"),
        rename("t.md", "b.md"),
      ]),
    ).toEqual(both("b.md", "pending"));
  });

  it("stays with its note in the middle of a swap", async () => {
    expect(
      await row_after({ "a.md": "one\n", "b.md": "two\n" }, [
        rename("a.md", "t.md"),
        rename("b.md", "a.md"),
        make_proposal_at("a.md"),
        rename("t.md", "b.md"),
      ]),
    ).toEqual(both("a.md", "pending"));
  });

  it("follows a rename back to the first name", async () => {
    expect(
      await row_after({ "a.md": "one\n" }, [
        rename("a.md", "b.md"),
        make_proposal_at("b.md"),
        rename("b.md", "a.md"),
      ]),
    ).toEqual(both("a.md", "pending"));
  });

  it("follows a rename that came while its edit was written", async () => {
    expect(
      await row_after({ "a.md": "one\n" }, [
        rename("a.md", "b.md"),
        make_proposal_at("a.md"),
      ]),
    ).toEqual(both("b.md", "pending"));
  });

  it("is missing when a later rename replaced its note", async () => {
    expect(
      await row_after({ "a.md": "one\n", "b.md": "two\n", "x.md": "x\n" }, [
        rename("x.md", "y.md"),
        make_proposal_at("b.md"),
        remove("b.md"),
        rename("a.md", "b.md"),
      ]),
    ).toEqual(both("b.md", "stale"));
  });

  it("is missing when the agent deletes the renamed note later", async () => {
    expect(
      await row_after({ "a.md": "one\n" }, [
        rename("a.md", "b.md"),
        make_proposal_at("b.md"),
        remove("b.md"),
      ]),
    ).toEqual(both("b.md", "stale"));
  });
});

describe("a typed proposal of the turn that renames its note", () => {
  async function proposed_after(disk: Record<string, string>) {
    const anchor = { "a.md": "one\n" };
    const queue = new AssistantProposalStore();
    const service = new AgentProposalService(
      {
        get_working_diff: () => Promise.resolve(diff_against(anchor, disk)),
        get_file_at_commit: () => Promise.resolve(anchor["a.md"]),
      },
      { write_note: () => Promise.resolve() },
      queue,
      () => 1700,
      { rewrite_links_in_text: (_vault_id, text) => Promise.resolve(text) },
    );
    const report = await service.produce({
      anchor: "anchor-sha",
      vault_id: "vault",
      native_proposals: [
        {
          path: "a.md",
          vault_id: "vault",
          base_content: "one\n",
          operations: [
            {
              kind: "replace_span",
              base_revision: compute_note_revision("one\n"),
              hunk_id: "h",
              start: 0,
              end: 3,
              text: "ONE",
            },
          ],
        } as never,
      ],
      origin: { session_id: "s", run_id: "r" },
      touched_paths: ["a.md", "b.md"],
      note_moves: {
        renames: [{ from: "a.md", to: "b.md" }],
        approved_deletions: [],
        unapproved_deletions: [],
        edited: [],
      },
      expected_mtimes: {},
    });
    expect(report.failed).toEqual([]);
    expect(report.proposed).toEqual(
      queue.pending.map((proposal) => proposal_path(proposal.target)),
    );
    return report.proposed;
  }

  it("follows the rename when the old name holds no note", async () => {
    expect(await proposed_after({ "b.md": "one\n" })).toEqual(["b.md"]);
  });

  it("stays when a new note has the old name", async () => {
    expect(await proposed_after({ "a.md": "new\n", "b.md": "one\n" })).toEqual([
      "a.md",
    ]);
  });
});

describe("the chat scopes when the agent renames a note", () => {
  it.each([
    ["with a checkpoint", true],
    ["with no repository", false],
  ])("get the new path %s", async (_case, has_repo) => {
    const { moved } = await run_turn(
      { "a.md": "one\n" },
      [rename("a.md", "b.md")],
      false,
      "acp",
      undefined,
      has_repo,
    );

    expect(moved).toEqual([{ from: "a.md", to: "b.md" }]);
  });
});
