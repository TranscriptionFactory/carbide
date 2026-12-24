/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { DOMParser, DOMSerializer } from "prosemirror-model";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import { schema } from "$lib/features/editor/adapters/schema";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

const HEADS = [
  "[!note|a\\*b\\*] Title",
  "[!note|a\\*b\\*]",
  "[!note|a\\*b] x\\*",
  "[!note|\\_a\\_]- Title",
  "[!note|\\`a\\`] Title",
  "[!note|\\~\\~a\\~\\~] Title",
  "[!note|\\=\\=a\\=\\=] Title",
  "[!note|\\<b>] Title",
  "[!note|\\$a\\$] Title",
  "[!note|a\\\\b] Title",
  "[!note|a\\-b] Title",
  "[!my\\*type\\*] Title",
  "[!my\\*type\\*]",
  "[!my\\_type]",
  "[!my_type]",
  "[!my_type|a_b] Title",
];

function callouts(markdown: string): string[] {
  const titles: string[] = [];
  parse_markdown(markdown).descendants((node) => {
    if (node.type === schema.nodes.callout_title) titles.push(node.textContent);
  });
  return titles;
}

describe("escaped characters in the head of a callout", () => {
  it.each(HEADS)("%s is the same after a load and a save", (head) => {
    const note = `> ${head}\n> body\n`;

    expect(callouts(note)).toHaveLength(1);
    expect(serialize_markdown(parse_markdown(note))).toBe(note);
  });

  it.each(HEADS)("%s is the same after an edit elsewhere", async (head) => {
    const callout = `> ${head}\n> body\n`;
    session = await start_typed_session(`top\n\n${callout}\nend\n`);
    session.cursor_after("top");

    session.type(" x");

    expect(session.markdown()).toBe(`top x\n\n${callout}\nend\n`);
  });

  it.each(HEADS)("%s is the same after a copy and a paste", (head) => {
    const note = `> ${head}\n> body\n`;
    const host = document.createElement("div");
    host.appendChild(
      DOMSerializer.fromSchema(schema).serializeFragment(
        parse_markdown(note).content,
      ),
    );

    expect(serialize_markdown(DOMParser.fromSchema(schema).parse(host))).toBe(
      note,
    );
  });

  it.each([
    "> > [!note|a\\*b\\*] Title\n> > body\n",
    "- item\n\n  > [!note|a\\*b\\*] Title\n  > body\n",
    "<details>\n<summary>S</summary>\n\n> [!note|a\\*b\\*] Title\n> body\n\n</details>\n",
  ])("is the same inside another block: %j", (note) => {
    const saved = serialize_markdown(parse_markdown(note));

    expect(saved).toContain("> [!note|a\\*b\\*] Title\n");
    expect(callouts(saved)).toEqual(callouts(note));
  });

  it("stays a callout with a character reference", () => {
    const note = "> [!note|&#42;a&#42;] Title\n> body\n";
    const saved = serialize_markdown(parse_markdown(note));

    expect(callouts(note)).toEqual(["Title"]);
    expect(callouts(saved)).toEqual(["Title"]);
  });

  it("is the same with CRLF line ends", () => {
    const saved = serialize_markdown(
      parse_markdown("> [!note|a\\*b\\*]\r\n> body\r\n"),
    );

    expect(saved).toContain("> [!note|a\\*b\\*]\n");
  });

  it("shows no escape in the default title", () => {
    expect(callouts("> [!my\\*type\\*]\n> body\n")).toEqual(["My*type*"]);
  });

  it("keeps the color of an escaped hex value", () => {
    const note = "> [!note|\\#ff0000] Title\n> body\n";
    const dom = DOMSerializer.fromSchema(schema).serializeNode(
      parse_markdown(note).child(0),
    ) as HTMLElement;

    expect(dom.style.getPropertyValue("--callout-color")).toBe("#ff0000");
    expect(serialize_markdown(parse_markdown(note))).toBe(note);
  });
});

it.each([
  ["[!note|<b>]", "[!note|\\<b>]"],
  ["[!note|a&amp;b]", "[!note|a\\&amp;b]"],
  ["[!note|a*b]", "[!note|a\\*b]"],
  ["[!a<b>]", "[!a\\<b>]"],
  ["[!my_type|a_b]", "[!my_type|a_b]"],
])("a typed %s is saved as %s and stays a callout", async (typed, head) => {
  session = await start_typed_session("");
  session.cursor_at_start();
  session.type(`> ${typed} Title`);
  expect(session.view.state.doc.child(0).type.name).toBe("callout");

  const saved = session.markdown();

  expect(saved).toContain(`> ${head} Title\n`);
  expect(callouts(saved)).toEqual(["Title"]);
});
