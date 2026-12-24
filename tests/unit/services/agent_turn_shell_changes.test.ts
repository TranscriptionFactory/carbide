import { describe, expect, it } from "vitest";
import { run_turn, shell, update } from "../helpers/agent_turn_harness";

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
