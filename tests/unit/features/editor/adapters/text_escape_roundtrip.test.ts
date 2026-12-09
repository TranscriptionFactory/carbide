import { describe, expect, it } from "vitest";
import type { Root } from "mdast";
import type { Node as PmNode } from "prosemirror-model";
import {
  parse_processor,
  stringify_processor,
} from "$lib/features/editor/adapters/remark_plugins/remark_processor";
import {
  parse_markdown,
  schema,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";

function parse(md: string): Root {
  return parse_processor.runSync(parse_processor.parse(md), md) as Root;
}

function serialize(tree: Root): string {
  return stringify_processor.stringify(tree) as string;
}

function roundtrip(md: string): string {
  return serialize(parse(md)).trimEnd();
}

describe("markdown text escaping (Layer-3 narrowed escaper)", () => {
  describe("literals stay unescaped", () => {
    const cases: Array<[string, string]> = [
      ["isolated asterisk", "a * b"],
      ["intra-word underscores", "snake_case_word"],
      ["unmatched bracket", "see [the docs]"],
      ["unmatched paren", "cost is 5 (each)"],
      ["mid-sentence hash", "use the # symbol"],
      ["mid-sentence ordered marker", "see 1. not a list here"],
      ["isolated backtick", "the ` char"],
    ];

    it.each(cases)("%s: %s", (_name, input) => {
      const out = roundtrip(input);
      expect(out).not.toContain("\\");
      expect(roundtrip(out)).toBe(out);
    });
  });

  describe("genuine markdown is preserved", () => {
    it("keeps emphasis as emphasis", () => {
      const out = roundtrip("*emphasis*");
      expect(out).toBe("*emphasis*");
      expect(parse(out).children[0]).toMatchObject({
        type: "paragraph",
        children: [{ type: "emphasis" }],
      });
    });

    it("keeps strong as strong", () => {
      const out = roundtrip("**bold**");
      expect(out).toBe("**bold**");
      expect(parse(out).children[0]).toMatchObject({
        type: "paragraph",
        children: [{ type: "strong" }],
      });
    });

    it("keeps inline code as code", () => {
      const out = roundtrip("`code`");
      expect(out).toBe("`code`");
      expect(parse(out).children[0]).toMatchObject({
        type: "paragraph",
        children: [{ type: "inlineCode", value: "code" }],
      });
    });

    it("escapes a genuine entity so it round-trips as literal text", () => {
      const out = roundtrip("\\&amp;");
      expect(out).toBe("\\&amp;");
      expect(parse(out).children[0]).toMatchObject({
        type: "paragraph",
        children: [{ type: "text", value: "&amp;" }],
      });
    });

    it("preserves a real emphasized delimiter run wrapped in text", () => {
      const out = roundtrip("a *b* c");
      expect(parse(out).children[0]).toMatchObject({
        type: "paragraph",
        children: [
          { type: "text", value: "a " },
          { type: "emphasis", children: [{ type: "text", value: "b" }] },
          { type: "text", value: " c" },
        ],
      });
    });
  });

  describe("hashes at line start", () => {
    it.each(["#tag", "#tag text", "a\n#tag", "- #tag", "> #tag", "#a/b-c"])(
      "keeps a tag unescaped: %j",
      (input) => {
        expect(roundtrip(input)).toBe(input);
      },
    );

    it.each(["\\# not a heading", "\\#", "\\### h", "a\n\\# b"])(
      "escapes a hash that would open a heading: %j",
      (input) => {
        const out = roundtrip(input);
        expect(out).toBe(input);
        expect(parse(out).children[0]).toMatchObject({ type: "paragraph" });
      },
    );
  });

  describe("escaped literals stay literal", () => {
    const cases: Array<[string, string]> = [
      ["\\[a](b)", "[a](b)"],
      ["\\[a][b]", "[a][b]"],
      ["\\!\\[a](b)", "![a](b)"],
      ["\\`a\\`", "`a`"],
      ["a \\`\\`b\\`\\` c", "a ``b`` c"],
      ["\\==a==", "==a=="],
      ["\\==a== and \\==b==", "==a== and ==b=="],
      ["\\<b>x", "<b>x"],
      ["&lt;div&gt;hi&lt;/div&gt;", "<div>hi</div>"],
      ["\\<ab:cd>", "<ab:cd>"],
      ["\\<!-- c -->", "<!-- c -->"],
    ];

    it.each(cases)("%j stays the text %j", (input, literal) => {
      const out = roundtrip(input);
      expect(parse(out).children[0]).toMatchObject({
        type: "paragraph",
        children: [{ type: "text", value: literal }],
      });
      expect(roundtrip(out)).toBe(out);
    });

    it.each([
      "a < b",
      "x<y",
      "a == b",
      "the ` char",
      "see [the docs]",
      "[[note]] and [[a|b]]",
    ])("leaves %j unescaped", (input) => {
      expect(roundtrip(input)).toBe(input);
    });
  });

  describe("idempotency", () => {
    const samples = [
      "a * b and snake_case_word",
      "see [the docs] and cost is 5 (each)",
      "*emphasis* with `code` and \\&amp;",
      "use the # symbol, 1. not a list",
    ];

    it.each(samples)("serialize(parse(x)) is stable for: %s", (sample) => {
      const once = roundtrip(sample);
      const twice = roundtrip(once);
      expect(twice).toBe(once);
    });
  });
});

const FOO_DEFINITION = "\n\n[foo]: /u\n";

function cycle(md: string): string {
  return serialize_markdown(parse_markdown(md));
}

function expect_stable_for_three_cycles(md: string): void {
  let current = md;
  for (let round = 1; round <= 3; round++) {
    current = cycle(current);
    expect(current, `cycle ${String(round)}`).toBe(md);
  }
}

function first_child(node: PmNode): PmNode {
  const child = node.firstChild;
  if (!child) throw new Error(`${node.type.name} has no children`);
  return child;
}

function first_block(md: string): PmNode {
  return first_child(parse_markdown(md));
}

function inline_parts(block: PmNode): Array<[string, string]> {
  const parts: Array<[string, string]> = [];
  block.forEach((child) => {
    const content =
      child.type.name === "raw_inline"
        ? (child.attrs["value"] as string)
        : child.textContent;
    parts.push([child.type.name, content]);
  });
  return parts;
}

function nodes_of_type(doc: PmNode, type_name: string): PmNode[] {
  const found: PmNode[] = [];
  doc.descendants((node) => {
    if (node.type.name === type_name) found.push(node);
  });
  return found;
}

function plain_bullet_doc(text: string): PmNode {
  const { doc, bullet_list, list_item, paragraph } = schema.nodes;
  return doc.create(null, [
    bullet_list.create(null, [
      list_item.create(null, [paragraph.create(null, schema.text(text))]),
    ]),
  ]);
}

describe("escaped bracket literals through the editor pipeline", () => {
  describe("task markers", () => {
    it.each([
      ["- \\[ ] literal\n", "[ ] literal"],
      ["- \\[x] literal\n", "[x] literal"],
      ["- \\[X] literal\n", "[X] literal"],
      ["1. \\[ ] literal\n", "[ ] literal"],
    ])("keeps %j a plain list item", (md, literal) => {
      expect_stable_for_three_cycles(md);
      const item = first_child(first_block(md));
      expect(item.type.name).toBe("list_item");
      expect(item.attrs).toMatchObject({ checked: null, task_status: null });
      expect(item.textContent).toBe(literal);
    });

    it.each(["> - \\[ ] literal\n", "- a\n  - \\[ ] literal\n"])(
      "keeps the escaped task marker in %j a plain list item",
      (md) => {
        expect_stable_for_three_cycles(md);
        const items = nodes_of_type(parse_markdown(md), "list_item");
        expect(items).not.toHaveLength(0);
        for (const item of items) {
          expect(item.attrs).toMatchObject({
            checked: null,
            task_status: null,
          });
        }
      },
    );

    it.each(["[-] literal", "[/] literal"])(
      "escapes the doing marker %j in a plain list item",
      (text) => {
        expect(serialize_markdown(plain_bullet_doc(text))).toBe(
          `- \\${text}\n`,
        );
      },
    );

    it.each([
      "- [ ] todo\n",
      "- [x] done\n",
      "- [-] doing\n",
      "1. [ ] todo\n",
      "- [ ] [x] literal\n",
      "- [x] [ ] literal\n",
      "- [-] [x] literal\n",
      "- [ ] [foo]: /u\n",
    ])("leaves the real task %j unescaped", (md) => {
      expect_stable_for_three_cycles(md);
      const item = first_child(first_block(md));
      expect(item.attrs["checked"]).not.toBeNull();
    });

    it.each(["[ ] literal\n", "[x] literal\n"])(
      "leaves a task shape outside a list item unescaped: %j",
      (md) => {
        expect_stable_for_three_cycles(md);
      },
    );
  });

  describe("definition shapes", () => {
    it("keeps an escaped definition a paragraph", () => {
      const md = "\\[foo]: /u\n";
      expect_stable_for_three_cycles(md);
      const doc = parse_markdown(md);
      expect(doc.childCount).toBe(1);
      expect(first_child(doc).type.name).toBe("paragraph");
      expect(inline_parts(first_child(doc))).toEqual([["text", "[foo]: /u"]]);
    });

    it.each(["> \\[foo]: /u\n", "- \\[foo]: /u\n"])(
      "keeps the escaped definition %j text inside its container",
      (md) => {
        expect_stable_for_three_cycles(md);
        expect(nodes_of_type(parse_markdown(md), "raw_block")).toHaveLength(0);
      },
    );

    it("leaves a definition shape on a paragraph continuation line unescaped", () => {
      expect_stable_for_three_cycles("a\n[foo]: /u\n");
    });
  });

  describe("references to a definition in the note", () => {
    it.each([
      ["\\[foo] text", [["text", "[foo] text"]]],
      ["\\[foo][]", [["text", "[foo][]"]]],
      ["\\[text]\\[foo]", [["text", "[text][foo]"]]],
      [
        "\\[text][foo]",
        [
          ["text", "[text]"],
          ["raw_inline", "[foo]"],
        ],
      ],
    ])("round-trips %j", (paragraph, parts) => {
      const md = paragraph + FOO_DEFINITION;
      expect_stable_for_three_cycles(md);
      expect(inline_parts(first_block(md))).toEqual(parts);
    });

    it("matches labels case-folded with whitespace collapsed", () => {
      const md = "\\[foo bar] x\n\n[Foo  Bar]: /u\n";
      expect_stable_for_three_cycles(md);
      expect(inline_parts(first_block(md))).toEqual([["text", "[foo bar] x"]]);
    });

    it.each([
      "# \\[foo] h",
      "| a |\n| --- |\n| \\[foo] |",
      "> \\[foo] x",
      "- a\n  - \\[foo] x",
      "*\\[foo]* x",
    ])("round-trips the escaped reference %j inside its container", (block) => {
      const md = block + FOO_DEFINITION;
      expect_stable_for_three_cycles(md);
      expect(nodes_of_type(parse_markdown(md), "raw_inline")).toHaveLength(0);
    });

    it("escapes a bracket after a literal backslash", () => {
      const md = "\\\\\\[foo] x" + FOO_DEFINITION;
      expect_stable_for_three_cycles(md);
      expect(inline_parts(first_block(md))).toEqual([["text", "\\[foo] x"]]);
    });

    it("does not escape an already escaped link opener twice", () => {
      expect_stable_for_three_cycles("\\[foo](u)" + FOO_DEFINITION);
    });

    it.each(["[foo] text", "[text][foo]", "[foo][]"])(
      "leaves the real reference %j unescaped",
      (paragraph) => {
        const md = paragraph + FOO_DEFINITION;
        expect_stable_for_three_cycles(md);
        expect(nodes_of_type(parse_markdown(md), "raw_inline")).toHaveLength(1);
      },
    );

    it("leaves a full reference to an undefined label unescaped", () => {
      const md = "[foo][bar]" + FOO_DEFINITION;
      expect_stable_for_three_cycles(md);
      expect(inline_parts(first_block(md))).toEqual([["text", "[foo][bar]"]]);
    });

    it.each(["[[foo]]", "[[foo]] and [[foo|alias]]"])(
      "leaves the wikilink %j to a defined label unescaped",
      (paragraph) => {
        expect_stable_for_three_cycles(paragraph + FOO_DEFINITION);
      },
    );
  });

  describe("brackets without a definition", () => {
    it.each(["see [the docs]\n", "[foo] text\n", "[[note]] and [[a|b]]\n"])(
      "leaves %j unescaped",
      (md) => {
        expect_stable_for_three_cycles(md);
      },
    );
  });

  describe("footnote references", () => {
    it("keeps an escaped footnote reference literal", () => {
      expect_stable_for_three_cycles("\\[^1] x\n\n[^1]: note\n");
    });

    it("leaves a real footnote reference unescaped", () => {
      const md = "[^1] x\n\n[^1]: note\n";
      expect_stable_for_three_cycles(md);
      expect(nodes_of_type(parse_markdown(md), "footnote_ref")).toHaveLength(1);
    });
  });
});
