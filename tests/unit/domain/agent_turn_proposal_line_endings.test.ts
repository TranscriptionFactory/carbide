import { describe, expect, it } from "vitest";
import {
  build_turn_proposals,
  type GitDiffHunk,
  type GitDiffLine,
} from "$lib/features/assistant/domain/agent_turn_proposals";
import {
  apply_edit_operations,
  validate_edit_operations,
} from "$lib/features/assistant/domain/edit_operations";
import { apply_proposal_hunks } from "$lib/features/assistant/domain/apply_proposal_hunks";
import { require_fixture } from "../helpers/require_fixture";

function line(
  type: GitDiffLine["type"],
  content: string,
  old_line: number | null,
  new_line: number | null,
): GitDiffLine {
  return { type, content, old_line, new_line };
}

function replace_line_two(eol: string, replacement: string): GitDiffHunk {
  return {
    file_path: "note.md",
    header: "@@ -1,3 +1,3 @@",
    lines: [
      line("context", `one${eol}`, 1, 1),
      line("deletion", `two${eol}`, 2, null),
      line("addition", replacement, null, 2),
      line("context", `three${eol}`, 3, 3),
    ],
  };
}

function build(base_content: string, hunks: GitDiffHunk[]) {
  return build_turn_proposals(
    [{ file: { note_path: "note.md", hunks }, base_content }],
    { session_id: "session-1", run_id: "run-1" },
    1700,
  );
}

function accept(base_content: string, hunks: GitDiffHunk[]) {
  const proposal = require_fixture(build(base_content, hunks)[0]);
  validate_edit_operations(proposal);
  return {
    typed: apply_edit_operations(proposal, base_content).content,
    untyped: apply_proposal_hunks(base_content, proposal.hunks),
  };
}

describe("line endings of an accepted agent edit", () => {
  it.each([
    ["the agent wrote CRLF", "TWO\r\n"],
    ["the agent wrote LF", "TWO\n"],
  ])("keeps a CRLF note CRLF when %s", (_case, replacement) => {
    const base = "one\r\ntwo\r\nthree\r\nfour\r\n";
    const expected = "one\r\nTWO\r\nthree\r\nfour\r\n";

    expect(accept(base, [replace_line_two("\r\n", replacement)])).toEqual({
      typed: expected,
      untyped: expected,
    });
  });

  it("keeps an LF note LF", () => {
    const base = "one\ntwo\nthree\nfour\n";
    const expected = "one\nTWO\nthree\nfour\n";

    expect(accept(base, [replace_line_two("\n", "TWO\n")])).toEqual({
      typed: expected,
      untyped: expected,
    });
  });

  it("leaves the endings of untouched lines alone in a mixed note", () => {
    const base = "one\ntwo\nthree\nfour\r\n";
    const expected = "one\nTWO\nthree\nfour\r\n";

    expect(accept(base, [replace_line_two("\n", "TWO\n")])).toEqual({
      typed: expected,
      untyped: expected,
    });
  });

  it("adds no carriage return to a last line without a terminator", () => {
    const base = "one\r\ntwo";
    const expected = "one\r\nTWO";
    const hunk: GitDiffHunk = {
      file_path: "note.md",
      header: "@@ -1,2 +1,2 @@",
      lines: [
        line("context", "one\r\n", 1, 1),
        line("deletion", "two", 2, null),
        line("addition", "TWO", null, 2),
      ],
    };

    expect(accept(base, [hunk])).toEqual({
      typed: expected,
      untyped: expected,
    });
  });

  it.each([
    ["CRLF", "two\r\n", "three\r\n"],
    ["LF", "two\n", "three\n"],
  ])(
    "leaves no lone CR when the agent ends the last line with %s",
    (_case, second, third) => {
      const base = "one\r\ntwo";
      const expected = "one\r\ntwo\r\nthree";
      const hunk: GitDiffHunk = {
        file_path: "note.md",
        header: "@@ -1,2 +1,3 @@",
        lines: [
          line("context", "one\r\n", 1, 1),
          line("deletion", "two", 2, null),
          line("addition", second, null, 2),
          line("addition", third, null, 3),
        ],
      };

      expect(accept(base, [hunk])).toEqual({
        typed: expected,
        untyped: expected,
      });
    },
  );

  it("leaves no lone CR when the agent removes an unterminated last line", () => {
    const hunk: GitDiffHunk = {
      file_path: "note.md",
      header: "@@ -1,2 +1 @@",
      lines: [
        line("context", "one\r\n", 1, 1),
        line("deletion", "two", 2, null),
      ],
    };

    expect(accept("one\r\ntwo", [hunk])).toEqual({
      typed: "one",
      untyped: "one",
    });
  });

  it("proposes nothing when the agent only ended the last line", () => {
    const hunk: GitDiffHunk = {
      file_path: "note.md",
      header: "@@ -2 +2 @@",
      lines: [
        line("deletion", "two", 2, null),
        line("addition", "two\r\n", null, 2),
      ],
    };

    expect(build("one\r\ntwo", [hunk])).toEqual([]);
  });

  it("proposes nothing when the agent changed only the line endings", () => {
    const only_endings = (text: string, at: number): GitDiffHunk => ({
      file_path: "note.md",
      header: `@@ -${String(at)} +${String(at)} @@`,
      lines: [
        line("deletion", `${text}\r\n`, at, null),
        line("addition", `${text}\n`, null, at),
      ],
    });

    expect(
      build("one\r\ntwo\r\nthree\r\n", [
        only_endings("one", 1),
        only_endings("three", 3),
      ]),
    ).toEqual([]);
  });
});
