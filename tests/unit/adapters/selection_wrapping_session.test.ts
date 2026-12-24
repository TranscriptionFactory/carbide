/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { TextSelection } from "prosemirror-state";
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

function text_start(editor: TypedEditorSession, text: string): number {
  let found = -1;
  editor.view.state.doc.descendants((node, pos) => {
    const index = node.isText ? (node.text ?? "").indexOf(text) : -1;
    if (found < 0 && index >= 0) found = pos + index;
  });
  return found;
}

function select_from_to(editor: TypedEditorSession, from: string, to: string) {
  const { doc, tr } = editor.view.state;
  const end = text_start(editor, to) + to.length;
  editor.view.dispatch(
    tr.setSelection(TextSelection.create(doc, text_start(editor, from), end)),
  );
}

function paste(editor: TypedEditorSession, text: string) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      types: ["text/plain"],
      items: [],
      files: [],
      getData: (type: string) => (type === "text/plain" ? text : ""),
    },
  });
  editor.view.dom.dispatchEvent(event);
}

describe("a delimiter typed on a selection", () => {
  it.each([
    ["(", "a (foo ![i](i.png) $m$ **b** bar) z\n"],
    ["[", "a [foo ![i](i.png) $m$ **b** bar] z\n"],
    ["{", "a {foo ![i](i.png) $m$ **b** bar} z\n"],
    ['"', 'a "foo ![i](i.png) $m$ **b** bar" z\n'],
  ])("%s keeps each inline node and mark", async (char, expected) => {
    const editor = await open("a foo ![i](i.png) $m$ **b** bar z\n");
    select_from_to(editor, "foo", "bar");

    editor.type(char);

    expect(editor.markdown()).toBe(expected);
  });

  it("keeps a hard break", async () => {
    const editor = await open("a foo\\\nbar z\n");
    select_from_to(editor, "foo", "bar");

    editor.type("(");

    expect(editor.markdown()).toBe("a (foo\\\nbar) z\n");
  });

  it("stays outside a link when the full link is selected", async () => {
    const editor = await open("a [foo](u.md) z\n");
    editor.select_text("foo");

    editor.type("(");

    expect(editor.markdown()).toBe("a ([foo](u.md)) z\n");
  });

  it("stays inside a link when a part of the link is selected", async () => {
    const editor = await open("a [one foo two](u.md) z\n");
    editor.select_text("foo");

    editor.type("(");

    expect(editor.markdown()).toBe("a [one (foo) two](u.md) z\n");
  });

  it("[[ keeps the image between the brackets", async () => {
    const editor = await open("a foo ![i](i.png) bar z\n");
    select_from_to(editor, "foo", "bar");

    editor.type("[[");

    expect(editor.markdown()).toContain("![i](i.png)");
  });
});

describe("a delimiter typed on a selection in formatted text shown as source", () => {
  it.each([
    ["(", "a **one (foo) bar** z\n"],
    ["{", "a **one {foo} bar** z\n"],
    ["*", "a **one *foo* bar** z\n"],
    ["`", "a **one `foo` bar** z\n"],
    ["~", "a **one ~~foo~~ bar** z\n"],
    ["=", "a **one ==foo== bar** z\n"],
    ["[[", "a **one [[foo]] bar** z\n"],
  ])("%s wraps the text", async (typed, expected) => {
    const editor = await open("a **one foo bar** z\n");
    editor.cursor_after("one");
    editor.select_text("foo");

    editor.type(typed);
    editor.cursor_after("z");

    expect(editor.markdown()).toBe(expected);
  });

  it("[[ makes a wikilink when the text showed no source before", async () => {
    const editor = await open("a **one foo bar** z\n");
    editor.select_text("foo");

    editor.type("[[");
    editor.cursor_after("z");

    expect(editor.markdown()).toBe("a **one [[foo]] bar** z\n");
  });

  it("keeps the text of a selection that leaves the source text", async () => {
    const editor = await open("a **one foo** bar z\n");
    editor.cursor_after("one");
    select_from_to(editor, "foo", "bar");

    editor.type("(");
    editor.cursor_after("z");

    expect(editor.markdown().replaceAll(/[*\\]/g, "")).toBe(
      "a one (foo bar) z\n",
    );
  });

  it.each(["(", "[", "*", "~"])(
    "%s keeps the text of a selection of two paragraphs",
    async (char) => {
      const editor = await open("a **one foo** z\n\nsix ten\n");
      editor.cursor_after("one");
      const from = editor.view.state.selection.from;
      const { doc, tr } = editor.view.state;
      editor.view.dispatch(
        tr.setSelection(TextSelection.create(doc, from, doc.content.size - 2)),
      );

      editor.type(char);

      const { textContent } = editor.view.state.doc;
      for (const word of ["one", "foo", "six", "ten"]) {
        expect(textContent).toContain(word);
      }
    },
  );
});

describe("a URL pasted on a selection in formatted text shown as source", () => {
  it.each(["https://u.example/", "<https://u.example/>"])(
    "links the text for %s",
    async (clipboard) => {
      const editor = await open("a **one foo bar** z\n");
      editor.cursor_after("one");
      editor.select_text("foo");

      paste(editor, clipboard);
      editor.cursor_after("z");

      expect(editor.markdown()).toBe(
        "a **one [foo](https://u.example/) bar** z\n",
      );
    },
  );

  it("replaces the selection when the clipboard has other text", async () => {
    const editor = await open("a **one foo bar** z\n");
    editor.cursor_after("one");
    editor.select_text("foo");

    paste(editor, "new");
    editor.cursor_after("z");

    expect(editor.markdown()).toBe("a **one new bar** z\n");
  });
});
