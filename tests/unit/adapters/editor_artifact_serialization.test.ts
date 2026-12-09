import { describe, expect, it } from "vitest";
import { EditorState } from "prosemirror-state";
import type { Node as PmNode } from "prosemirror-model";
import {
  parse_markdown,
  serialize_markdown,
  schema,
} from "$lib/features/editor/adapters/markdown_pipeline";
import {
  create_wiki_link_converter_prose_plugin,
  wiki_link_plugin_key,
} from "$lib/features/editor/adapters/wiki_link_plugin";

const SPACER = "\u200B";

function scan_wiki_links(markdown: string): PmNode {
  const state = EditorState.create({
    schema,
    doc: parse_markdown(markdown),
    plugins: [
      create_wiki_link_converter_prose_plugin({ link_type: schema.marks.link }),
    ],
  });
  const scan = state.tr.setMeta(wiki_link_plugin_key, { action: "full_scan" });
  return state.apply(scan).doc;
}

function markdown_link(text: string): PmNode {
  return schema.text(text, [
    schema.marks.link.create({
      href: "https://x.y",
      link_source: "markdown",
    }),
  ]);
}

function doc_of(...blocks: PmNode[]): PmNode {
  return schema.nodes.doc.create(null, blocks);
}

function paragraph(...inline: PmNode[]): PmNode {
  return schema.nodes.paragraph.create(null, inline);
}

function hard_break(): PmNode {
  return schema.nodes.hardbreak.create();
}

function block_structure(node: PmNode): string {
  const children: string[] = [];
  node.forEach((child) => {
    if (!child.isInline) children.push(block_structure(child));
  });
  return children.length > 0
    ? `${node.type.name}(${children.join(",")})`
    : node.type.name;
}

function break_only_blocks(content: () => PmNode[]) {
  return {
    "list item": doc_of(
      schema.nodes.bullet_list.create(null, [
        schema.nodes.list_item.create(null, [paragraph(...content())]),
      ]),
    ),
    heading: doc_of(schema.nodes.heading.create({ level: 2 }, content())),
    quote: doc_of(
      schema.nodes.blockquote.create(null, [paragraph(...content())]),
    ),
  };
}

const WITH_BREAK = break_only_blocks(() => [hard_break()]);
const WITHOUT_BREAK = break_only_blocks(() => []);

const LONE_BACKSLASH_LINE = /^(?:\s*(?:[-*+>]|\d+[.)]|#{1,6}))*\s*\\$/m;

describe("link caret spacer on serialize", () => {
  it("drops the U+200B the wiki-link scan puts after a link", () => {
    const doc = scan_wiki_links("see [[note]] here\n");

    expect(doc.textContent).toContain(SPACER);
    expect(serialize_markdown(doc)).toBe("see [[note]] here\n");
  });

  it("drops the U+200B the markdown-link input rule puts after a link", () => {
    const doc = doc_of(
      paragraph(markdown_link("site"), schema.text(`${SPACER} more`)),
    );

    expect(serialize_markdown(doc)).toBe("[site](https://x.y) more\n");
  });

  it.each([
    ["inside a word", `a${SPACER}b\n`],
    ["after bold text", `**b**${SPACER}x\n`],
    ["before a wiki link", `${SPACER}[[note]]\n`],
  ])("keeps a U+200B typed %s", (_name, markdown) => {
    expect(serialize_markdown(scan_wiki_links(markdown))).toBe(markdown);
  });
});

describe("trailing hard break on serialize", () => {
  it.each(["list item", "heading", "quote"] as const)(
    "writes a %s holding only a hard break like the same block without it",
    (block) => {
      const markdown = serialize_markdown(WITH_BREAK[block]);

      expect(markdown).not.toMatch(LONE_BACKSLASH_LINE);
      expect(markdown).toBe(serialize_markdown(WITHOUT_BREAK[block]));
    },
  );

  it.each(["list item", "heading"] as const)(
    "re-parses a %s holding only a hard break to the same block structure",
    (block) => {
      const doc = WITH_BREAK[block];

      expect(block_structure(parse_markdown(serialize_markdown(doc)))).toBe(
        block_structure(doc),
      );
    },
  );

  it("drops a hard break that ends a paragraph after text", () => {
    const doc = doc_of(
      paragraph(schema.text("one"), hard_break()),
      paragraph(schema.text("two")),
    );

    expect(serialize_markdown(doc)).toBe("one\n\ntwo\n");
  });

  it("drops a trailing hard break whose only follower was the link spacer", () => {
    const doc = doc_of(
      paragraph(markdown_link("site"), schema.text(SPACER), hard_break()),
    );

    expect(serialize_markdown(doc)).toBe("[site](https://x.y)\n");
  });

  it("keeps a hard break followed by a U+200B that does not follow the link", () => {
    const doc = doc_of(
      paragraph(markdown_link("site"), hard_break(), schema.text(SPACER)),
    );

    expect(serialize_markdown(doc)).toBe(`[site](https://x.y)\\\n${SPACER}\n`);
  });
});
