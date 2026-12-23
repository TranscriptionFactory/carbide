import { describe, expect, it, vi } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import {
  AgentRunner,
  AssistantChatStore,
  AssistantProposalStore,
  AssistantSessionStore,
  type RunEvent,
} from "$lib/features/assistant";
import { AgentProposalService } from "$lib/features/assistant/application/agent_proposal_service";
import type { GitDiffHunk } from "$lib/features/assistant/domain/agent_turn_proposals";
import type { GitDiff } from "$lib/features/git";
import { VaultStore } from "$lib/features/vault";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import { create_test_run_starter } from "../../adapters/test_run_starter";
import { create_test_vault } from "../helpers/test_fixtures";
import { require_fixture } from "../helpers/require_fixture";

const provider: AiProviderConfig = {
  id: "claude",
  name: "Claude Code",
  transport: { kind: "cli", command: "claude", args: ["-p"] },
};

type Disk = Map<string, string>;
type Step = {
  tool: string;
  paths: string[];
  ok?: boolean;
  run?: (disk: Disk) => void;
  before_end?: (chat: AssistantChatStore) => void;
  // How the backend let the call run. Default: a prompt the user answered when
  // auto-approve is off, and nothing when it is on.
  consent?: "answered" | "flipped" | "unasked";
};

function diff_against(anchor: Disk, disk: Disk): GitDiff {
  const hunks: GitDiffHunk[] = [];
  for (const [file_path, old] of anchor) {
    const next = disk.get(file_path);
    if (next === old) continue;
    hunks.push({
      file_path,
      header: "@@ @@",
      lines: [
        { type: "deletion", content: old, old_line: 1, new_line: null },
        ...(next === undefined
          ? []
          : [
              {
                type: "addition" as const,
                content: next,
                old_line: null,
                new_line: 1,
              },
            ]),
      ],
    });
  }
  for (const [file_path, content] of disk) {
    if (anchor.has(file_path)) continue;
    hunks.push({
      file_path,
      header: "@@ @@",
      lines: [{ type: "addition", content, old_line: null, new_line: 1 }],
    });
  }
  return { additions: 0, deletions: 0, hunks };
}

async function run_turn(
  files: Record<string, string>,
  steps: Step[],
  auto_approve = false,
  backend: "acp" | "native" = "acp",
) {
  const disk: Disk = new Map(Object.entries(files));
  const anchor: Disk = new Map(disk);
  const chat = new AssistantChatStore(new AssistantSessionStore());
  chat.set_mode("agent");
  chat.add_user_message("organize my notes");
  chat.set_auto_approve(auto_approve);
  const vault = new VaultStore();
  vault.set_vault(create_test_vault());
  const proposals = new AssistantProposalStore();

  async function* events(): AsyncIterable<RunEvent> {
    for (const [index, step] of steps.entries()) {
      const id = `call-${String(index)}`;
      yield {
        type: "tool_start",
        id,
        name: step.tool,
        kind: "other",
        input_summary: "",
        paths: step.paths,
        mutating: true,
        locations: [],
      };
      await Promise.resolve();
      const consent = step.consent ?? (auto_approve ? "unasked" : "answered");
      if (consent !== "unasked") {
        yield {
          type: "permission_request",
          request_id: `ask-${id}`,
          tool_call_id: id,
          name: step.tool,
          kind: "other",
          input_summary: "",
          paths: step.paths,
          mutating: true,
          options: [],
        };
      }
      step.before_end?.(chat);
      if (consent !== "unasked") {
        yield {
          type: "permission_resolved",
          request_id: `ask-${id}`,
          outcome: "selected:allow_once",
          auto: consent === "flipped",
        };
      }
      if (step.ok !== false) step.run?.(disk);
      yield {
        type: "tool_end",
        id,
        name: step.tool,
        ok: step.ok !== false,
        paths: step.paths,
        mutating: true,
      };
    }
    yield { type: "done", stats: {} };
  }

  const producer = new AgentProposalService(
    {
      get_working_diff: () => Promise.resolve(diff_against(anchor, disk)),
      get_file_at_commit: (path) =>
        Promise.resolve(require_fixture(anchor.get(path))),
    },
    {
      write_note: (path, content) => {
        disk.set(path, content);
        return Promise.resolve();
      },
    },
    proposals,
    () => 1700,
  );
  const runner = new AgentRunner(
    create_test_run_starter(events),
    chat,
    vault,
    {
      create_checkpoint: () =>
        Promise.resolve({ status: "created" as const, sha: "anchor-sha" }),
    },
    vi.fn(),
    vi.fn(),
    producer,
    () => Promise.resolve(null),
    { proposals, ops: new OpStore() },
    () => Promise.resolve(),
  );
  const result = await runner.run_turn(provider, "organize my notes", backend);
  expect(result.status).toBe("done");
  const notice = (chat.active?.messages ?? [])
    .map((message) => message.content)
    .filter((content) => content.startsWith("Not everything"))
    .join("\n");
  return { files: Object.fromEntries(disk), notice, proposals };
}

function rename(from: string, to: string, extra: Partial<Step> = {}): Step {
  return {
    tool: "mcp__carbide__rename_note",
    paths: [from, to],
    run: (disk) => {
      disk.set(to, require_fixture(disk.get(from)));
      disk.delete(from);
    },
    ...extra,
  };
}

function remove(path: string, extra: Partial<Step> = {}): Step {
  return {
    tool: "mcp__carbide__delete_note",
    paths: [path],
    run: (disk) => disk.delete(path),
    ...extra,
  };
}

function update(path: string, content: string): Step {
  return {
    tool: "mcp__carbide__update_note",
    paths: [path],
    run: (disk) => disk.set(path, content),
  };
}

function create(path: string, content: string): Step {
  return { ...update(path, content), tool: "mcp__carbide__create_note" };
}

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
