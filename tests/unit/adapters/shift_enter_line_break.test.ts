/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function open(markdown: string) {
  session = await start_typed_session(markdown);
  return session;
}

function shift_enter(editor: TypedEditorSession): boolean {
  return editor.press("Enter", { shiftKey: true });
}

const MATH = "$x^2$";
const IMAGE = "![a](b.png)";

describe("Shift+Enter after typed text", () => {
  it.each([
    ["a paragraph", "one\n", "one", "one\nZ\n"],
    ["a bullet item", "- one\n- six\n", "one", "- one\n  Z\n- six\n"],
    ["a numbered item", "1. one\n2. six\n", "one", "1. one\n   Z\n2. six\n"],
    ["a task", "- [ ] one\n- [x] six\n", "one", "- [ ] one\n  Z\n- [x] six\n"],
    ["a quote", "> one\n", "one", "> one\n> Z\n"],
    [
      "a callout body",
      "> [!note] t\n> one\n",
      "one",
      "> [!note] t\n> one\n> Z\n",
    ],
    [
      "a table cell",
      "| a | b |\n| --- | --- |\n| one | c |\n",
      "one",
      "| a | b |\n| --- | --- |\n| one<br>Z | c |\n",
    ],
    ["a code block", "```js\none\n```\n", "one", "```js\none\nZ\n```\n"],
    ["a heading", "## one\n\nsix\n", "one", "## one\n\nZ\n\nsix\n"],
    ["text after math", `${MATH} one\n`, "one", `${MATH} one\nZ\n`],
    ["text after an image", `${IMAGE} one\n`, "one", `${IMAGE} one\nZ\n`],
    ["text after a hard break", "a\\\none\n", "one", "a\\\none\nZ\n"],
    ["bold text", "**one**\n", "one", "**one**\nZ\n"],
    ["a link", "[one](u.md)\n", "one", "[one](u.md)\nZ\n"],
  ])("breaks the line in %s", async (_name, source, after, expected) => {
    const editor = await open(source);
    editor.cursor_after(after);

    expect(shift_enter(editor)).toBe(true);
    editor.type("Z");

    expect(editor.markdown()).toBe(expected);
    expect(serialize_markdown(parse_markdown(expected))).toBe(expected);
  });
});

describe("Shift+Enter inside a line", () => {
  it.each([
    ["a paragraph", "one two\n", "one\ntwo\n"],
    ["bold text", "**one two** six\n", "**one\ntwo** six\n"],
    ["a link", "[one two](u.md) six\n", "[one\ntwo](u.md) six\n"],
    ["a heading", "## one two\n", "## one\n\ntwo\n"],
    ["a heading with marks", "## one **two**\n", "## one\n\n**two**\n"],
  ])("keeps the text of %s and no space at the break", async (...row) => {
    const [, source, expected] = row;
    const editor = await open(source);
    editor.cursor_before("two");

    shift_enter(editor);

    expect(editor.markdown()).toBe(expected);
  });

  it("replaces the selected text", async () => {
    const editor = await open("one two six\n");
    editor.select_text("two");
    shift_enter(editor);
    expect(editor.markdown()).toBe("one\nsix\n");
  });

  it("puts an empty line above a heading when the cursor is at its start", async () => {
    const editor = await open("## one\n");
    editor.cursor_before("one");
    shift_enter(editor);
    expect(editor.view.state.doc.child(1).type.name).toBe("heading");
    expect(editor.view.state.doc.child(1).textContent).toBe("one");
  });
});

describe("Shift+Enter beside a line end", () => {
  it.each([
    ["two times in a paragraph", "one\n", "one\n\nZ\n"],
    ["two times in a list item", "- one\n", "- one\n\n  Z\n"],
    ["two times in a quote", "> one\n", "> one\n>\n> Z\n"],
  ])("%s makes a new paragraph", async (_name, source, expected) => {
    const editor = await open(source);
    editor.cursor_after("one");
    shift_enter(editor);
    shift_enter(editor);
    editor.type("Z");
    expect(editor.markdown()).toBe(expected);
  });

  it("writes no blank line that a hard break then turns into text", async () => {
    const editor = await open("one\\\ntwo\n");
    editor.cursor_before("two");
    shift_enter(editor);
    expect(editor.markdown()).toBe("one\n\ntwo\n");
  });

  it("writes nothing extra when no text follows", async () => {
    const editor = await open("one\n");
    editor.cursor_after("one");
    shift_enter(editor);
    expect(editor.markdown()).toBe("one\n");
  });

  it("is one undo step", async () => {
    const editor = await open("one two\n");
    editor.cursor_before("two");
    shift_enter(editor);
    editor.press("z", { ctrlKey: true });
    expect(editor.markdown()).toBe("one two\n");
  });

  it("goes to the body from a callout title and keeps the title", async () => {
    const editor = await open("> [!note] title\n> body\n");
    editor.cursor_after("tit");
    shift_enter(editor);
    editor.type("Z");
    expect(editor.markdown()).toBe("> [!note] title\n> Zbody\n");
  });
});
