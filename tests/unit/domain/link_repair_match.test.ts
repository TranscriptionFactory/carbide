import { describe, expect, it } from "vitest";
import repair_fixture from "../../fixtures/link_repair_cases.json";
import { is_link_repair } from "$lib/features/assistant/domain/link_repair_match";

const rename = { from: "notes/old.md", to: "archive/new.md" };

const single_renames = repair_fixture.cases.filter(
  (repair) =>
    repair.expected_changed && Object.keys(repair.target_map).length === 1,
);

describe("is_link_repair", () => {
  it("has rewriter cases to check", () => {
    expect(single_renames.length).toBeGreaterThan(3);
  });

  it.each(single_renames.map((repair) => [repair.name, repair] as const))(
    "accepts the output of the link rewriter: %s",
    (_name, repair) => {
      const [[from, to] = ["", ""]] = Object.entries(repair.target_map);

      expect(
        is_link_repair(repair.input_markdown, repair.expected_markdown, {
          from,
          to: String(to),
        }),
      ).toBe(true);
    },
  );

  it.each([
    ["text next to the link", "x [[notes/old]]", "y [[archive/new]]"],
    ["an added line", "[[notes/old]]", "[[archive/new]]\nmine"],
    ["another link", "[[notes/other]]", "[[archive/new]]"],
    ["another target", "[[notes/old]]", "[[archive/third]]"],
    ["the display text", "[[notes/old|a]]", "[[archive/new|b]]"],
    ["the heading", "[[notes/old#a]]", "[[archive/new#b]]"],
    ["a bare link to another note", "[[old]]", "[[third]]"],
    ["a Markdown link", "[a](old.md)", "[a](../archive/third.md)"],
    ["the text of a Markdown link", "[a](old.md)", "[b](../archive/new.md)"],
    ["the fragment of a Markdown link", "[a](old.md#a)", "[a](new.md#b)"],
    ["a link outside the moved note", "[a](c.md)", "[a](../drafts/c.md)"],
    ["the form of a link", "[[old]]", "[a](new.md)"],
    ["the title of a link", '[a](old.md "x")', '[a](new.md "y")'],
    ["a title that is added", "[a](old.md)", '[a](new.md "y")'],
    ["the alias in a table", "[[old\\|a]]", "[[new\\|b]]"],
    ["the escape in a table", "[[old\\|a]]", "[[new|a]]"],
    ["the name of a definition", "[a]: old.md", "[b]: new.md"],
    ["a definition of another note", "[a]: old.md", "[a]: third.md"],
    ["a footnote", "[^1]: old.md", "[^1]: new.md"],
    ["an added link", "[[notes/old]]", "[[archive/new]] [[archive/new]]"],
  ])("rejects an edit of %s", (_case, before, after) => {
    expect(is_link_repair(before, after, rename)).toBe(false);
  });
});
