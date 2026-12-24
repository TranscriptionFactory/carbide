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

// The form that collect_diff_hunks gives (src-tauri/tests/git_diff_no_final_newline.rs).
const NO_NEWLINE = line(
  "no_newline",
  "\\ No newline at end of file",
  null,
  null,
);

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
        NO_NEWLINE,
        line("addition", "TWO", null, 2),
        NO_NEWLINE,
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
    "keeps the last line end that the agent wrote with %s",
    (_case, second, third) => {
      const base = "one\r\ntwo";
      const expected = "one\r\ntwo\r\nthree\r\n";
      const hunk: GitDiffHunk = {
        file_path: "note.md",
        header: "@@ -1,2 +1,3 @@",
        lines: [
          line("context", "one\r\n", 1, 1),
          line("deletion", "two", 2, null),
          NO_NEWLINE,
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

  it("ends the new last line when the agent removes an unterminated one", () => {
    const hunk: GitDiffHunk = {
      file_path: "note.md",
      header: "@@ -1,2 +1 @@",
      lines: [
        line("context", "one\r\n", 1, 1),
        line("deletion", "two", 2, null),
        NO_NEWLINE,
      ],
    };

    expect(accept("one\r\ntwo", [hunk])).toEqual({
      typed: "one\r\n",
      untyped: "one\r\n",
    });
  });

  it("proposes the last line end when the agent added only that", () => {
    const hunk: GitDiffHunk = {
      file_path: "note.md",
      header: "@@ -2 +2 @@",
      lines: [
        line("deletion", "two", 2, null),
        NO_NEWLINE,
        line("addition", "two\r\n", null, 2),
      ],
    };

    expect(accept("one\r\ntwo", [hunk])).toEqual({
      typed: "one\r\ntwo\r\n",
      untyped: "one\r\ntwo\r\n",
    });
  });

  it("removes the last line end of a CRLF note when the agent removed it", () => {
    const hunk: GitDiffHunk = {
      file_path: "note.md",
      header: "@@ -1,2 +1,2 @@",
      lines: [
        line("context", "one\r\n", 1, 1),
        line("deletion", "two\r\n", 2, null),
        line("addition", "two", null, 2),
        NO_NEWLINE,
      ],
    };

    expect(accept("one\r\ntwo\r\n", [hunk])).toEqual({
      typed: "one\r\ntwo",
      untyped: "one\r\ntwo",
    });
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

describe.each([
  ["LF", "\n"],
  ["CRLF", "\r\n"],
])("a %s note with no line end after its last line", (_name, eol) => {
  const base = ["# n", "", "first", "", "last"].join(eol);

  function expect_accepted(hunk: GitDiffHunk, agent_text: string, from = base) {
    expect(accept(from, [hunk])).toEqual({
      typed: agent_text,
      untyped: agent_text,
    });
    const shown = build(from, [hunk]).flatMap((proposal) =>
      proposal.hunks.flatMap(({ lines }) =>
        lines.map(({ content }) => content),
      ),
    );
    expect(shown.join("\n")).not.toContain("No newline");
  }

  it("takes text that the agent added after the last line", () => {
    expect_accepted(
      {
        file_path: "note.md",
        header: "@@ -2,4 +2,5 @@",
        lines: [
          line("context", eol, 2, 2),
          line("context", `first${eol}`, 3, 3),
          line("context", eol, 4, 4),
          line("deletion", "last", 5, null),
          NO_NEWLINE,
          line("addition", `last${eol}`, null, 5),
          line("addition", "ADDED", null, 6),
          NO_NEWLINE,
        ],
      },
      `${base}${eol}ADDED`,
    );
  });

  it("takes an edit near the end that leaves the last line alone", () => {
    expect_accepted(
      {
        file_path: "note.md",
        header: "@@ -1,5 +1,5 @@",
        lines: [
          line("context", `# n${eol}`, 1, 1),
          line("context", eol, 2, 2),
          line("deletion", `first${eol}`, 3, null),
          line("addition", `FIRST${eol}`, null, 3),
          line("context", eol, 4, 4),
          line("context", "last", 5, 5),
          NO_NEWLINE,
        ],
      },
      base.replace("first", "FIRST"),
    );
  });

  it("takes the removal of the last line end", () => {
    expect_accepted(
      {
        file_path: "note.md",
        header: "@@ -4,2 +4,2 @@",
        lines: [
          line("context", eol, 4, 4),
          line("deletion", `last${eol}`, 5, null),
          line("addition", "last", null, 5),
          NO_NEWLINE,
        ],
      },
      base,
      `${base}${eol}`,
    );
  });

  it("keeps the last line as it is when only an earlier hunk is accepted", () => {
    const middle = ["a", "b", "c", "d", "e", "f", "g", "h"].join(eol);
    const from = ["one", middle, "last"].join(eol);
    const first: GitDiffHunk = {
      file_path: "note.md",
      header: "@@ -1,2 +1,2 @@",
      lines: [
        line("deletion", `one${eol}`, 1, null),
        line("addition", `ONE${eol}`, null, 1),
        line("context", `a${eol}`, 2, 2),
      ],
    };
    const last: GitDiffHunk = {
      file_path: "note.md",
      header: "@@ -9,2 +9,2 @@",
      lines: [
        line("context", `h${eol}`, 9, 9),
        line("deletion", "last", 10, null),
        NO_NEWLINE,
        line("addition", `last${eol}`, null, 10),
      ],
    };
    const { hunks } = require_fixture(build(from, [first, last])[0]);
    const accept_only = (index: number) =>
      apply_proposal_hunks(
        from,
        hunks.map((hunk, at) => ({ ...hunk, selected: at === index })),
      );

    expect(accept_only(0)).toBe(["ONE", middle, "last"].join(eol));
    expect(accept_only(1)).toBe(`${from}${eol}`);
  });
});

it("keeps a line that has the text of the marker", () => {
  const hunk: GitDiffHunk = {
    file_path: "note.md",
    header: "@@ -1 +1,2 @@",
    lines: [
      line("context", "one\n", 1, 1),
      line("addition", "\\ No newline at end of file\n", null, 2),
    ],
  };

  expect(accept("one\n", [hunk]).typed).toBe(
    "one\n\\ No newline at end of file\n",
  );
});
