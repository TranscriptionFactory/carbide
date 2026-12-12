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
