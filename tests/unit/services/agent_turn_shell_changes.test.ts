import { describe, expect, it } from "vitest";
import { compute_note_revision } from "$lib/features/assistant/domain/note_revision";
import type { Proposal } from "$lib/features/assistant/types/proposal";
import type { NativeProposal } from "$lib/generated/bindings";
import {
  rename,
  run_turn,
  shell,
  update,
  type Step,
} from "../helpers/agent_turn_harness";
import { make_proposal } from "../helpers/assistant_proposal_fixtures";
import { create_test_vault } from "../helpers/test_fixtures";

const FILES = { "a.md": "one\n", "b.md": "two\n", "c.md": "three\n" };

describe("a turn that runs a shell command", () => {
  it("names the files that the command changed and leaves them on disk", async () => {
    const { files, notice, proposals, refresh_vault, chat } = await run_turn(
      FILES,
      [
        shell((disk) => {
          disk.set("a.md", "ONE\n");
          disk.set("new.md", "new\n");
          disk.delete("b.md");
        }),
      ],
    );

    expect(files).toEqual({
      "a.md": "ONE\n",
      "c.md": "three\n",
      "new.md": "new\n",
    });
    expect(notice).toContain("a.md, b.md, new.md");
    expect(notice).not.toContain("c.md");
    expect(proposals.proposals).toEqual([]);
    expect(chat.active?.changed_files ?? []).toEqual([]);
    expect(refresh_vault).toHaveBeenCalledTimes(1);
  });

  it("proposes the edit of a tool and names only the other files", async () => {
    const { files, notice, proposals } = await run_turn(FILES, [
      update("a.md", "ONE\n"),
      shell((disk) => {
        disk.set("b.md", "TWO\n");
      }),
    ]);

    expect(files["a.md"]).toBe("one\n");
    expect(files["b.md"]).toBe("TWO\n");
    expect(proposals.proposals.map((p) => p.target)).toEqual([
      { kind: "note", note_path: "a.md" },
    ]);
    expect(notice).toContain("b.md");
    expect(notice).not.toContain("a.md");
  });

  it("names the files of a command that failed after it wrote", async () => {
    const { notice } = await run_turn(FILES, [
      {
        ...shell(() => {}, { ok: false }),
        fail: (disk) => {
          disk.set("a.md", "ONE\n");
        },
      },
    ]);
    expect(notice).toContain("a.md");
  });

  it("names forty files without forty names", async () => {
    const files = Object.fromEntries(
      Array.from({ length: 40 }, (_, i) => [
        `n${String(i).padStart(2, "0")}.md`,
        "old\n",
      ]),
    );
    const { notice } = await run_turn(files, [
      shell((disk) => {
        for (const path of Object.keys(files)) disk.set(path, "new\n");
      }),
    ]);
    expect(notice).toContain("n19.md and 20 more");
  });

  it("refreshes the file tree when the vault has no checkpoint", async () => {
    const { notice, refresh_vault } = await run_turn(
      FILES,
      [
        shell((disk) => {
          disk.set("a.md", "ONE\n");
        }),
      ],
      false,
      "acp",
      undefined,
      false,
    );
    expect(refresh_vault).toHaveBeenCalledTimes(1);
    expect(notice).toBe("");
  });

  it("says nothing about a command that changed no file", async () => {
    const { notice } = await run_turn(FILES, [shell(() => {})]);
    expect(notice).toBe("");
  });

  it("does not name the files of the app folder", async () => {
    const { notice } = await run_turn(FILES, [
      shell((disk) => {
        disk.set(".carbide/assistant/index.json", "{}\n");
      }),
    ]);
    expect(notice).toBe("");
  });
});

describe("a turn in which no shell command ran", () => {
  it.each([
    ["the user denied it", shell(() => {}, { consent: "denied", ok: false })],
    [
      "it was the checkpoint tool",
      shell(() => {}, { tool: "mcp__carbide__create_checkpoint" }),
    ],
  ])("does not blame it for an edit of the user: %s", async (_case, step) => {
    const { files, notice } = await run_turn(FILES, [
      step,
      {
        tool: "Read",
        paths: ["c.md"],
        kind: "read",
        mutating: false,
        consent: "unasked",
        run: (disk) => {
          disk.set("a.md", "typed by the user\n");
        },
      },
    ]);
    expect(files["a.md"]).toBe("typed by the user\n");
    expect(notice).toBe("");
  });
});

describe("a turn whose changes git cannot read", () => {
  const no_diff = () => Promise.reject(new Error("no repository"));
  const typed: Step = {
    tool: "mcp__carbide__edit_note",
    paths: [],
    mutating: false,
    proposals: [
      {
        vault_id: String(create_test_vault().id),
        path: "a.md",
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
      } as NativeProposal,
    ],
  };
  const run = (steps: Step[], queued: Proposal[] = []) =>
    run_turn(FILES, steps, false, "acp", undefined, true, queued, no_diff);

  it("keeps the typed proposals next to a shell command and says what was not read", async () => {
    const { proposals, notice } = await run([typed, shell(() => {})]);

    expect(proposals.pending.map((p) => p.target)).toEqual([
      { kind: "note", note_path: "a.md" },
    ]);
    expect(notice).toContain("shell command");
    expect(notice).toContain("could not be read");
  });

  it("names the notes that the turn wrote, which stay on disk", async () => {
    const { files, proposals, notice } = await run([
      typed,
      update("b.md", "TWO\n"),
    ]);

    expect(files["b.md"]).toBe("TWO\n");
    expect(proposals.pending).toHaveLength(1);
    expect(notice).toContain("b.md");
    expect(notice).not.toContain("shell command");
  });

  it("still moves the earlier proposals of a renamed note", async () => {
    const { proposals } = await run(
      [rename("b.md", "z.md"), shell(() => {})],
      [make_proposal({ id: "p", target: { kind: "note", note_path: "b.md" } })],
    );
    expect(proposals.get("p")?.target).toEqual({
      kind: "note",
      note_path: "z.md",
    });
  });
});
