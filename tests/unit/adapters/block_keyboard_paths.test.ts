/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { TextSelection } from "prosemirror-state";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";
import { toggle_heading_fold } from "$lib/features/editor/adapters/heading_fold_plugin";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function open(markdown: string) {
  session = await start_typed_session(markdown);
  return session;
}

const move = (editor: TypedEditorSession, key: "ArrowUp" | "ArrowDown") =>
  editor.press(key, { altKey: true });

const NESTED = "- aa\n  - bb\n  - cc\n- dd\n";
const SECTIONS = "intro\n\n# A\n\na1\n\n## Sub\n\n# B\n\nb1\n";

describe("Alt+Up and Alt+Down", () => {
  it.each([
    ["a paragraph up", "aa\n\nbb\n\ncc\n", "bb", "ArrowUp", "bb\n\naa\n\ncc\n"],
    [
      "a paragraph down",
      "aa\n\nbb\n\ncc\n",
      "bb",
      "ArrowDown",
      "aa\n\ncc\n\nbb\n",
    ],
    ["text after math", "aa\n\n$x$ bb\n", "bb", "ArrowUp", "$x$ bb\n\naa\n"],
    [
      "text after an image",
      "aa\n\n![i](i.png) bb\n",
      "bb",
      "ArrowUp",
      "![i](i.png) bb\n\naa\n",
    ],
    [
      "text after a hard break",
      "aa\n\nb\\\nbb\n",
      "\nbb",
      "ArrowUp",
      "b\\\nbb\n\naa\n",
    ],
    [
      "a list item with its children",
      NESTED,
      "aa",
      "ArrowDown",
      "- dd\n- aa\n  - bb\n  - cc\n",
    ],
    [
      "a nested list item",
      NESTED,
      "cc",
      "ArrowUp",
      "- aa\n  - cc\n  - bb\n- dd\n",
    ],
    [
      "a task and its state",
      "- [ ] aa\n- [x] bb\n",
      "bb",
      "ArrowUp",
      "- [x] bb\n- [ ] aa\n",
    ],
    [
      "a quote as one block",
      "aa\n\n> bb\n>\n> cc\n",
      "cc",
      "ArrowUp",
      "> bb\n>\n> cc\n\naa\n",
    ],
    [
      "a code block",
      "aa\n\n```\nbb\n```\n",
      "bb",
      "ArrowUp",
      "```\nbb\n```\n\naa\n",
    ],
    [
      "a section up",
      SECTIONS,
      "B",
      "ArrowUp",
      "intro\n\n# B\n\nb1\n\n# A\n\na1\n\n## Sub\n",
    ],
    [
      "a section down",
      SECTIONS,
      "A",
      "ArrowDown",
      "intro\n\n# B\n\nb1\n\n# A\n\na1\n\n## Sub\n",
    ],
  ] as const)("moves %s", async (_name, source, at, key, expected) => {
    const editor = await open(source);
    editor.cursor_after(at === "\nbb" ? "bb" : at);

    expect(move(editor, key)).toBe(true);

    expect(editor.markdown()).toBe(expected);
  });

  it.each([
    ["the first block", "aa\n\nbb\n", "aa", "ArrowUp"],
    ["the first item of a nested list", NESTED, "bb", "ArrowUp"],
    ["the last item of a nested list", NESTED, "cc", "ArrowDown"],
    ["a first section below an introduction", SECTIONS, "A", "ArrowUp"],
    ["the only subsection", SECTIONS, "Sub", "ArrowUp"],
    ["the last section", SECTIONS, "B", "ArrowDown"],
    [
      "the first block below the properties",
      "---\nk: v\n---\n\naa\n",
      "aa",
      "ArrowUp",
    ],
  ] as const)("keeps %s in its place", async (_name, source, at, key) => {
    const editor = await open(source);
    editor.cursor_after(at);

    expect(move(editor, key)).toBe(true);

    expect(editor.markdown()).toBe(source);
  });

  it("keeps the cursor in the moved text", async () => {
    const editor = await open("aa\n\nbcd\n\nee\n");
    editor.cursor_after("bc");
    move(editor, "ArrowUp");
    editor.type("Z");
    expect(editor.markdown()).toBe("bcZd\n\naa\n\nee\n");
  });

  it("moves all the selected blocks and keeps the selection", async () => {
    const editor = await open("aa\n\nbb\n\ncc\n\ndd\n");
    editor.cursor_before("bb");
    const { from } = editor.view.state.selection;
    editor.view.dispatch(
      editor.view.state.tr.setSelection(
        TextSelection.create(editor.view.state.doc, from, from + 6),
      ),
    );
    move(editor, "ArrowUp");
    expect(editor.markdown()).toBe("bb\n\ncc\n\naa\n\ndd\n");
    const { selection, doc } = editor.view.state;
    expect(doc.textBetween(selection.from, selection.to, "|")).toBe("bb|cc");
  });

  it("makes each move one undo step", async () => {
    const editor = await open("aa\n\nbb\n\ncc\n");
    editor.cursor_after("cc");
    move(editor, "ArrowUp");
    move(editor, "ArrowUp");
    editor.press("z", { ctrlKey: true });
    expect(editor.markdown()).toBe("aa\n\ncc\n\nbb\n");
  });

  it("goes past a folded section, not into it", async () => {
    const editor = await open("aa\n\n# F\n\nhidden\n\n# G\n");
    toggle_heading_fold(editor.view, 4);
    editor.cursor_after("aa");
    move(editor, "ArrowDown");
    expect(editor.markdown()).toBe("# F\n\nhidden\n\naa\n\n# G\n");
  });
});

describe("Tab in the last cell of a table", () => {
  it.each([
    [
      "a body row",
      "| a | b |\n| --- | ---: |\n| cc | dd |\n",
      "dd",
      "| a | b |\n| --- | ---: |\n| cc | dd |\n| Z |  |\n",
    ],
    [
      "a table with only a header",
      "| a | bb |\n| --- | --- |\n",
      "bb",
      "| a | bb |\n| --- | --- |\n| Z |  |\n",
    ],
    [
      "a cell with math and a line break",
      "| a | b |\n| --- | --- |\n| c | $x$<br>dd |\n",
      "dd",
      "| a | b |\n| --- | --- |\n| c | $x$<br>dd |\n| Z |  |\n",
    ],
  ])("adds a row below %s", async (_name, source, at, expected) => {
    const editor = await open(source);
    editor.cursor_after(at);

    expect(editor.press("Tab")).toBe(true);
    editor.type("Z");

    expect(editor.markdown().replaceAll(/ +/g, " ")).toBe(
      expected.replaceAll(/ +/g, " "),
    );
  });

  it("gives the new cells the alignment of their columns", async () => {
    const editor = await open("| a | b |\n| --- | ---: |\n| cc | dd |\n");
    editor.cursor_after("dd");
    editor.press("Tab");
    const row = editor.view.state.doc.firstChild?.lastChild;
    expect(row?.lastChild?.attrs["alignment"]).toBe("right");
  });

  it("is one undo step", async () => {
    const source = "| a | b |\n| --- | --- |\n| cc | dd |\n";
    const editor = await open(source);
    editor.cursor_after("dd");
    editor.press("Tab");
    editor.press("z", { ctrlKey: true });
    expect(editor.view.state.doc.firstChild?.childCount).toBe(2);
  });

  it("goes to the next cell from a cell that is not the last", async () => {
    const editor = await open("| a | b |\n| --- | --- |\n| cc | dd |\n");
    editor.cursor_after("cc");
    editor.press("Tab");
    expect(editor.view.state.selection.$from.parent.textContent).toBe("dd");
    expect(editor.view.state.doc.firstChild?.childCount).toBe(2);
  });
});

describe("the slash menu in a list item", () => {
  it.each([
    ["/h2", "- aa\n- ## Title\n"],
    ["/code", "- aa\n- ```\n  Title\n  ```\n"],
    ["/blockquote", "- aa\n- > Title\n"],
    ["/todo", "- aa\n- [ ] Title\n"],
    ["/ordered", "1. aa\n2. Title\n"],
    ["/bullet", "- aa\n- Title\n"],
  ])("%s keeps the list and the text of the item", async (typed, expected) => {
    const editor = await open("- aa\n- Title\n");
    editor.cursor_before("Title");

    editor.type(typed);
    editor.press("Enter");

    expect(editor.markdown()).toBe(expected);
  });

  it("puts a block in place of a later paragraph of the item", async () => {
    const editor = await open("- aa\n\n  Title\n");
    editor.cursor_before("Title");
    editor.type("/h2");
    editor.press("Enter");
    expect(editor.markdown()).toBe("- aa\n  ## Title\n");
  });
});
