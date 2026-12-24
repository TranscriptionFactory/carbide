/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { EditorState, TextSelection } from "prosemirror-state";
import { create_markdown_link_input_rule_prose_plugin } from "$lib/features/editor/adapters/markdown_link_input_rule";
import { serialize_markdown } from "$lib/features/editor/adapters/markdown_pipeline";
import { schema } from "$lib/features/editor/adapters/schema";
import { create_wiki_link_converter_prose_plugin } from "$lib/features/editor/adapters/wiki_link_plugin";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function type_after(source: string, text: string): Promise<string> {
  session = await start_typed_session(`${source}end\n`);
  session.cursor_after("end");
  session.type(` ${text}`);
  return session.markdown();
}

const LINE_STARTS = [
  ["plain text", "text "],
  ["inline math", "$x^2$ "],
  ["an image", "![p](p.png) "],
  ["a hard break", "one\\\n"],
];

describe.each(LINE_STARTS)("syntax typed after %s", (_name, start) => {
  it.each([
    ["a link in code", "`[d](https://d.example/)` z"],
    ["a wikilink in code", "`[[zebra]]` z"],
    ["a wikilink with a label in code", "`[[zebra|the label]]` z"],
    ["a link between other text in code", "`a [d](b.md) c` z"],
    ["emphasis in code", "`a *b* c` z"],
    ["math in code", "`$x$` z"],
    ["a link in bold text", "**[d](https://d.example/)** z"],
    ["a wikilink in bold text", "**[[zebra]]** z"],
    ["emphasis in bold text", "**a *b* c** z"],
    ["code as the text of a link", "[`x`](https://d.example/) z"],
    ["math", "$a$ z"],
    ["a link after one backtick", "the ` key [d](https://d.example/) z"],
  ])("keeps %s", async (_case, text) => {
    expect(await type_after(start ?? "", text)).toBe(`${start}end ${text}\n`);
  });
});

// The order of two marks on the same text has no meaning.
describe("a link and a mark on the same text", () => {
  it.each([
    ["struck", "~~[d](https://d.example/)~~", "[~~d~~](https://d.example/)"],
    [
      "highlighted",
      "==[d](https://d.example/)==",
      "[==d==](https://d.example/)",
    ],
    ["bold", "[**d**](https://d.example/)", "**[d](https://d.example/)**"],
  ])("keeps both when the text is %s", async (_name, typed, saved) => {
    expect(await type_after("", `${typed} z`)).toBe(`end ${saved} z\n`);
  });
});

describe("a link typed in bold text while the source stays hidden", () => {
  it.each([
    ["a [d](u.md", ")", "**a [d](u.md) c**\n"],
    ["a [[zebra]", "]", "**a [[zebra]] c**\n"],
  ])("keeps the bold text around %s%s", (before, typed, expected) => {
    const link_type = schema.marks.link;
    const bold = schema.text(`${before} c`, [schema.marks.strong.create()]);
    const doc = schema.nodes.doc.create(
      null,
      schema.nodes.paragraph.create(null, bold),
    );
    const state = EditorState.create({
      doc,
      selection: TextSelection.create(doc, before.length + 1),
      plugins: [
        create_markdown_link_input_rule_prose_plugin({ link_type }),
        create_wiki_link_converter_prose_plugin({ link_type }),
      ],
    });

    const next = state.apply(state.tr.insertText(typed));

    expect(serialize_markdown(next.doc)).toBe(expected);
  });
});

describe("backticks typed around content that exists", () => {
  it.each([
    ["an image", "![p](p.png)"],
    ["a link", "[d](u.md)"],
    ["bold text", "**d**"],
  ])("keep the Markdown of %s", async (_name, content) => {
    session = await start_typed_session(`a z ${content} b\n`);
    session.cursor_after("a z ");
    session.type("`");
    session.cursor_before(" b");
    session.type("`");
    session.cursor_after(" b");

    expect(session.markdown()).toBe(`a z \`${content}\` b\n`);
  });
});

describe("a link typed in formatted text that shows as source", () => {
  it.each(["[d](https://d.example/)", "[[zebra]]"])(
    "keeps the formatting around %s",
    async (link) => {
      session = await start_typed_session("**foo bar** z\n");
      session.cursor_after("foo");
      session.type(` ${link}`);
      session.cursor_after("z");

      expect(session.markdown()).toBe(`**foo ${link} bar** z\n`);
    },
  );
});
