/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { undo } from "prosemirror-history";
import { TextSelection } from "prosemirror-state";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

const NOTE = "some **bold** tail\n\nnext para here\n";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function open_with_source(markdown = NOTE) {
  session = await start_typed_session(markdown);
  session.cursor_after("bo");
  expect(session.view.state.doc.textContent).toContain("**bold**");
  return session;
}

function extend_to_after(editor: TypedEditorSession, text: string) {
  const { doc, tr, selection } = editor.view.state;
  let end = -1;
  doc.descendants((node, pos) => {
    const index = node.isText ? (node.text ?? "").indexOf(text) : -1;
    if (index >= 0) end = pos + index + text.length;
  });
  editor.view.dispatch(
    tr.setSelection(TextSelection.create(doc, selection.from, end)),
  );
}

describe("a delimiter typed on a selection that starts in text shown as source", () => {
  it("a backtick makes a code block, and one undo gives the note back", async () => {
    const editor = await open_with_source();
    extend_to_after(editor, "next para");

    editor.type("`");
    const markdown = editor.markdown();
    for (const word of ["some", "bo", "ld", "tail", "next para", "here"]) {
      expect(markdown).toContain(word);
    }
    expect(markdown).toContain("```\n**ld** tail\nnext para\n```");

    undo(editor.view.state, editor.view.dispatch);
    expect(editor.markdown()).toBe(NOTE);
  });

  it.each(["(", "[", "{", "*", '"', "'", "~", "="])(
    "%s deletes no text of two paragraphs, and one undo gives the note back",
    async (char) => {
      const editor = await open_with_source();
      extend_to_after(editor, "next para");

      editor.type(char);
      const { textContent } = editor.view.state.doc;
      for (const word of ["some", "bo", "ld", "tail", "next para", "here"]) {
        expect(textContent).toContain(word);
      }

      undo(editor.view.state, editor.view.dispatch);
      expect(editor.markdown()).toBe(NOTE);
    },
  );

  it.each(["(", "`", "*", "~"])(
    "%s deletes no text of one paragraph",
    async (char) => {
      const editor = await open_with_source();
      extend_to_after(editor, "tail");

      editor.type(char);
      editor.cursor_after("here");

      const plain = editor.markdown().replaceAll(/[^a-z\n ]/g, "");
      expect(plain).toBe("some bold tail\n\nnext para here\n");
    },
  );
});

describe("a delimiter typed on a selection inside text shown as source", () => {
  it.each([
    ["(", "a **one (foo) bar** z\n"],
    ["*", "a **one *foo* bar** z\n"],
    ["`", "a **one `foo` bar** z\n"],
  ])("%s wraps the text", async (typed, expected) => {
    session = await start_typed_session("a **one foo bar** z\n");
    session.cursor_after("one");
    session.select_text("foo");

    session.type(typed);
    session.cursor_after("z");

    expect(session.markdown()).toBe(expected);
  });

  it.each(["~", "=", "[["])("%s deletes no text", async (typed) => {
    session = await start_typed_session("a **one foo bar** z\n");
    session.cursor_after("one");
    session.select_text("foo");

    session.type(typed);
    session.cursor_after("z");

    const words = session.markdown().replaceAll("&#x20;", " ");
    expect(words.replaceAll(/[^a-z ]/g, "")).toBe("a one foo bar z");
  });
});

describe("text typed in text shown as source with no delimiter on a selection", () => {
  it.each(["x", "`", "(", "*"])(
    "%s goes in at the caret as it is",
    async (char) => {
      const editor = await open_with_source();

      editor.type(char);

      expect(editor.view.state.doc.firstChild?.textContent).toBe(
        `some **bo${char}ld** tail`,
      );
    },
  );

  it("a letter replaces the selection", async () => {
    const editor = await open_with_source();
    extend_to_after(editor, "tail");

    editor.type("x");

    expect(editor.view.state.doc.firstChild?.textContent).toBe("some **box");
  });
});
