/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import type { Node as PmNode } from "prosemirror-model";
import { schema } from "$lib/features/editor/adapters/schema";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

const { nodes, marks } = schema;
const TABLE = "| a | b |\n| --- | --- |\n| c | d |\n";

function paragraph(...content: PmNode[]): PmNode {
  return nodes.paragraph.create(null, content);
}

function table_doc(header: PmNode[], cell: PmNode[]): PmNode {
  return nodes.doc.create(null, [
    nodes.table.create(null, [
      nodes.table_row.create(null, nodes.table_header.create(null, header)),
      nodes.table_row.create(null, nodes.table_cell.create(null, cell)),
    ]),
  ]);
}

const h = () => paragraph(schema.text("h"));
const text = (value: string) => schema.text(value);
const bold = (value: string) => schema.text(value, [marks.strong.create()]);

describe("saving a table cell that holds more than one line", () => {
  const rows: Array<{
    name: string;
    header?: PmNode[];
    cell: PmNode[];
    saved: string;
  }> = [
    {
      name: "two paragraphs",
      cell: [paragraph(text("d")), paragraph(text("x"))],
      saved: "| h |\n| --- |\n| d<br>x |\n",
    },
    {
      name: "two paragraphs in the header row",
      header: [paragraph(text("h")), paragraph(text("i"))],
      cell: [paragraph(text("d"))],
      saved: "| h<br>i |\n| --- |\n| d |\n",
    },
    {
      name: "an empty paragraph between two lines",
      cell: [paragraph(text("d")), paragraph(), paragraph(text("x"))],
      saved: "| h |\n| --- |\n| d<br><br>x |\n",
    },
    {
      name: "bold text on each line",
      cell: [paragraph(bold("d")), paragraph(bold("x"))],
      saved: "| h |\n| --- |\n| **d**<br>**x** |\n",
    },
    {
      name: "a pipe character on the second line",
      cell: [paragraph(text("d")), paragraph(text("x|y"))],
      saved: "| h |\n| --- |\n| d<br>x\\|y |\n",
    },
    {
      name: "a hard break inside one paragraph",
      cell: [paragraph(text("d"), nodes.hardbreak.create(), text("x"))],
      saved: "| h |\n| --- |\n| d<br>x |\n",
    },
  ];

  it.each(rows)("keeps $name", ({ header, cell, saved }) => {
    const doc = table_doc(header ?? [h()], cell);

    const markdown = serialize_markdown(doc);

    expect(markdown).toBe(saved);
    expect(serialize_markdown(parse_markdown(markdown))).toBe(saved);
  });

  it("writes no line break for a cell that holds only a hard break", () => {
    const doc = table_doc([h()], [paragraph(nodes.hardbreak.create())]);

    expect(serialize_markdown(doc)).toBe("| h |\n| --- |\n|  |\n");
  });
});

describe("Enter in a table cell", () => {
  let session: TypedEditorSession | null = null;

  afterEach(() => {
    session?.destroy();
    session = null;
  });

  async function open(markdown: string) {
    session = await start_typed_session(markdown);
    return session;
  }

  it("saves the text that follows it", async () => {
    const editor = await open(TABLE);
    editor.cursor_after("d");

    editor.press("Enter");
    editor.type("x");

    expect(editor.markdown()).toBe(
      "| a | b |\n| --- | --- |\n| c | d<br>x |\n",
    );
  });

  it("gives the document that a reload gives", async () => {
    const editor = await open(TABLE);
    editor.cursor_after("c");

    editor.press("Enter");
    editor.type("x");

    const table = editor.view.state.doc.firstChild;
    const reloaded = parse_markdown(editor.markdown()).firstChild;
    expect(table?.toJSON()).toEqual(reloaded?.toJSON());
  });

  it("keeps the cursor in the same cell", async () => {
    const editor = await open(TABLE);
    editor.cursor_after("c");

    editor.press("Enter");

    const { $from } = editor.view.state.selection;
    expect($from.node(-1).type.name).toBe("table_cell");
    expect($from.index(-2)).toBe(0);
    expect($from.parentOffset).toBe($from.parent.content.size);
  });

  it("splits the text at the cursor in a header cell", async () => {
    const editor = await open("| one two | b |\n| --- | --- |\n| c | d |\n");
    editor.cursor_after("one");

    editor.press("Enter");

    expect(editor.markdown()).toContain("| one<br> two | b |");
  });

  it("replaces the selected text", async () => {
    const editor = await open("| a |\n| --- |\n| one mid two |\n");
    editor.select_text(" mid ");

    editor.press("Enter");

    expect(editor.markdown()).toContain("| one<br>two |");
  });

  it("keeps the break outside inline code", async () => {
    const editor = await open("| a |\n| --- |\n| `onetwo` |\n");
    editor.cursor_after("one");

    editor.press("Enter");

    expect(editor.markdown()).toContain("| `one`<br>`two` |");
  });

  it("is undone in one step", async () => {
    const editor = await open(TABLE);
    editor.cursor_after("d");

    editor.press("Enter");
    editor.press("z", { ctrlKey: true });

    expect(editor.markdown()).toBe(TABLE);
  });

  it("still splits a paragraph outside a table", async () => {
    const editor = await open("onetwo\n");
    editor.cursor_after("one");

    editor.press("Enter");

    expect(editor.markdown()).toBe("one\n\ntwo\n");
  });
});
