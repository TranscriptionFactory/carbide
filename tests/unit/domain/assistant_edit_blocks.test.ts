import { describe, expect, it } from "vitest";
import {
  apply_edit_blocks,
  format_edit_block,
  parse_edit_blocks,
} from "$lib/features/assistant";

describe("parse_edit_blocks", () => {
  it("strips exactly the newline after each opening tag and before each closing tag", () => {
    const reply =
      "<edit>\n<search>\nold line\n</search>\n<replace>\nnew line\n</replace>\n</edit>";

    expect(parse_edit_blocks(reply)).toEqual({
      status: "edits",
      blocks: [{ search: "old line", replace: "new line" }],
    });
  });

  it("keeps a deliberate trailing blank line inside the search text", () => {
    const reply =
      "<edit>\n<search>\nold\n\n</search>\n<replace>\nnew\n</replace>\n</edit>";

    expect(parse_edit_blocks(reply)).toEqual({
      status: "edits",
      blocks: [{ search: "old\n", replace: "new" }],
    });
  });

  it("reads an empty replace as a deletion", () => {
    const reply =
      "<edit>\n<search>\ndrop me\n</search>\n<replace>\n</replace>\n</edit>";

    expect(parse_edit_blocks(reply)).toEqual({
      status: "edits",
      blocks: [{ search: "drop me", replace: "" }],
    });
  });

  it("keeps blocks in reply order and ignores commentary and code fences around them", () => {
    const reply = [
      "Here are the edits:",
      "```xml",
      format_edit_block("a", "A"),
      "```",
      "and one more",
      format_edit_block("b", "B"),
    ].join("\n");

    expect(parse_edit_blocks(reply)).toEqual({
      status: "edits",
      blocks: [
        { search: "a", replace: "A" },
        { search: "b", replace: "B" },
      ],
    });
  });

  it.each([
    ["a single line", "old", "new"],
    ["a trailing blank line and an empty replace", "old\n", ""],
    ["a leading blank line", "\nold", "\nnew"],
  ])(
    "reads back exactly what the prompt's block format wrote, for %s",
    (_case, search, replace) => {
      expect(parse_edit_blocks(format_edit_block(search, replace))).toEqual({
        status: "edits",
        blocks: [{ search, replace }],
      });
    },
  );

  it("returns the reply text when the provider proposed no edits", () => {
    expect(parse_edit_blocks("  The note has no spelling mistakes.\n")).toEqual(
      {
        status: "no_edits",
        reply: "The note has no spelling mistakes.",
      },
    );
  });

  it("flags a reply whose edit block never closes as malformed", () => {
    const reply = `${format_edit_block("a", "A")}\n<edit>\n<search>\nb\n</search>\n<replace>\nB`;

    expect(parse_edit_blocks(reply)).toEqual({ status: "malformed" });
  });

  it.each([
    ["the only block", ""],
    ["the first of two blocks", format_edit_block("b", "B")],
  ])(
    "refuses a replace text that holds its own closing tag, in %s",
    (_case, rest) => {
      const reply = `${format_edit_block("intro", "Close it with </replace> and go on.\nLine two.")}\n${rest}`;

      expect(parse_edit_blocks(reply)).toEqual({ status: "malformed" });
    },
  );
});

describe("parse_edit_blocks on a reply that was cut after a complete block", () => {
  const complete = format_edit_block("a", "A");

  it.each([
    ["before the next search tag", `${complete}\n<edit>\n`],
    ["inside the next search tag", `${complete}\n<edit>\n<sea`],
    ["inside the next edit tag", `${complete}\n<ed`],
    ["before the closing edit tag", complete.replace(/\n<\/edit>$/, "")],
    ["inside the closing edit tag", complete.replace(/dit>$/, "")],
  ])("refuses a cut %s", (_case, reply) => {
    expect(parse_edit_blocks(reply)).toEqual({ status: "malformed" });
  });

  it("accepts blocks that never use the edit tag", () => {
    const reply = "<search>\na\n</search>\n<replace>\nA\n</replace>";

    expect(parse_edit_blocks(reply)).toEqual({
      status: "edits",
      blocks: [{ search: "a", replace: "A" }],
    });
  });

  it("accepts a replace text that names the edit tag", () => {
    const replace = "Each block starts with <edit> and holds two parts.";

    expect(parse_edit_blocks(format_edit_block("a", replace))).toEqual({
      status: "edits",
      blocks: [{ search: "a", replace }],
    });
  });
});

describe("apply_edit_blocks", () => {
  it("replaces the one matching span and leaves every other byte alone", () => {
    const content = "# Plan\n\n- tomatos\n- herbs\n";

    expect(
      apply_edit_blocks(content, [
        { search: "- tomatos", replace: "- tomatoes" },
      ]),
    ).toEqual({
      status: "applied",
      content: "# Plan\n\n- tomatoes\n- herbs\n",
    });
  });

  it("applies blocks in order, each to the result of the one before", () => {
    const result = apply_edit_blocks("one two", [
      { search: "one", replace: "three" },
      { search: "three two", replace: "done" },
    ]);

    expect(result).toEqual({ status: "applied", content: "done" });
  });

  it("inserts replacement text literally, even when it looks like a replace pattern", () => {
    const result = apply_edit_blocks("price: x\n", [
      { search: "x", replace: "$& and $1 and $$" },
    ]);

    expect(result).toEqual({
      status: "applied",
      content: "price: $& and $1 and $$\n",
    });
  });

  it("fails, naming the edit, when the search text does not occur", () => {
    const result = apply_edit_blocks("alpha\nbeta\n", [
      { search: "alpha", replace: "ALPHA" },
      { search: "gamma", replace: "GAMMA" },
    ]);

    expect(result).toEqual({
      status: "failed",
      message: "Edit 2 of 2: its search text was not found.",
    });
  });

  it("fails rather than guess when the search text occurs more than once", () => {
    const result = apply_edit_blocks("- item\n- item\n", [
      { search: "- item", replace: "- thing" },
    ]);

    expect(result).toEqual({
      status: "failed",
      message:
        "Edit 1 of 1: its search text matches 2 places, not exactly one.",
    });
  });

  it("writes the replace text into an empty document when the search is empty", () => {
    expect(
      apply_edit_blocks("  \n", [{ search: "", replace: "# New note\n" }]),
    ).toEqual({ status: "applied", content: "# New note\n" });
  });

  it("refuses an empty search on a document that has content", () => {
    expect(
      apply_edit_blocks("# Plan\n", [{ search: "", replace: "# Other" }]),
    ).toEqual({
      status: "failed",
      message:
        "Edit 1 of 1: its search text is empty, which works only on an empty document.",
    });
  });
});

describe("apply_edit_blocks counts every matching place", () => {
  it.each([
    ["characters", "aaa", "aa"],
    ["blank lines", "x\n\n\ny", "\n\n"],
    ["repeated list lines", "- a\n- a\n- a\n", "- a\n- a\n"],
  ])("refuses a search text that overlaps itself, for %s", (_case, ...args) => {
    const [content, search] = args;

    expect(apply_edit_blocks(content, [{ search, replace: "Z" }])).toEqual({
      status: "failed",
      message:
        "Edit 1 of 1: its search text matches 2 places, not exactly one.",
    });
  });
});

describe("apply_edit_blocks with invisible differences", () => {
  it.each([
    [
      "a no-break space",
      "run 10\u00a0km now\n",
      "10 km",
      "11 km",
      "run 11\u00a0km now\n",
    ],
    [
      "a curly apostrophe",
      "it\u2019s old\n",
      "it's old",
      "it's new",
      "it\u2019s new\n",
    ],
    [
      "curly quotes",
      "say \u201chi\u201d\n",
      'say "hi"',
      'shout "hi"',
      "shout \u201chi\u201d\n",
    ],
    ["a tab", "x\n\tcode\n", "    code", "    more", "x\n\tmore\n"],
    [
      "decomposed accents",
      "un cafe\u0301 noir\n",
      "caf\u00e9 noir",
      "caf\u00e9 blanc",
      "un cafe\u0301 blanc\n",
    ],
    [
      "a decomposed search text",
      "un caf\u00e9 noir\n",
      "cafe\u0301 noir",
      "cafe\u0301 blanc",
      "un caf\u00e9 blanc\n",
    ],
    [
      "CRLF line ends",
      "a\r\nb\r\nc\r\n",
      "a\nb",
      "a\nB\nB2",
      "a\r\nB\r\nB2\r\nc\r\n",
    ],
  ])(
    "applies the edit and keeps the note's own form of the text around it, for %s",
    (_case, content, search, replace, expected) => {
      expect(apply_edit_blocks(content, [{ search, replace }])).toEqual({
        status: "applied",
        content: expected,
      });
    },
  );

  it("writes the line end of the note when an exact match gets more lines", () => {
    expect(
      apply_edit_blocks("alpha\r\nbeta\r\n", [
        { search: "alpha", replace: "A\nA2" },
      ]),
    ).toEqual({ status: "applied", content: "A\r\nA2\r\nbeta\r\n" });
  });

  it("writes the line end of the matched lines in a note with mixed line ends", () => {
    expect(
      apply_edit_blocks("a\r\nb\nc\n", [{ search: "b\nc", replace: "B\nC" }]),
    ).toEqual({ status: "applied", content: "a\r\nB\nC\n" });
  });

  it("prefers the one exact place over a second place that only looks the same", () => {
    expect(
      apply_edit_blocks("it\u2019s\nit's\n", [
        { search: "it's", replace: "it is" },
      ]),
    ).toEqual({ status: "applied", content: "it\u2019s\nit is\n" });
  });

  it("refuses a search text that matches two places after normalization", () => {
    expect(
      apply_edit_blocks("10\u00a0km\n10\u202fkm\n", [
        { search: "10 km", replace: "11 km" },
      ]),
    ).toEqual({
      status: "failed",
      message:
        "Edit 1 of 1: its search text matches 2 places, not exactly one.",
    });
  });

  it("refuses overlapping places after normalization", () => {
    expect(
      apply_edit_blocks("\u2019\u2019\u2019", [{ search: "''", replace: "x" }]),
    ).toMatchObject({ status: "failed" });
  });

  it("refuses a match that starts inside one character of the note", () => {
    expect(
      apply_edit_blocks("\tcode\n", [{ search: "  code", replace: "x" }]),
    ).toEqual({
      status: "failed",
      message: "Edit 1 of 1: its search text was not found.",
    });
  });

  it("replaces the whole match when the kept part would split a tab", () => {
    expect(
      apply_edit_blocks("\tcode\n", [
        { search: "    code", replace: "  code2" },
      ]),
    ).toEqual({ status: "applied", content: "  code2\n" });
  });

  it("never keeps a letter apart from the accent that changes", () => {
    expect(
      apply_edit_blocks("caf\u00e9\n", [
        { search: "cafe\u0301", replace: "cafe\u0300" },
      ]),
    ).toEqual({ status: "applied", content: "cafe\u0300\n" });
  });
});
