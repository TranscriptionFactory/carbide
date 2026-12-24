/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { TextSelection } from "prosemirror-state";
import { undo } from "prosemirror-history";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function backtick(markdown: string, from: string, to: string) {
  session = await start_typed_session(markdown);
  const { view } = session;
  session.select_text(from);
  const start = view.state.selection.from;
  session.select_text(to);
  const end = view.state.selection.to;
  view.dispatch(
    view.state.tr.setSelection(
      TextSelection.create(view.state.doc, start, end),
    ),
  );
  session.type("`");
  view.state.doc.check();
  return session;
}

describe("a backtick typed on a selection across blocks", () => {
  it.each([
    [
      "keeps the text before and after the selection",
      "one two\n\nthree four\n",
      "two",
      "three",
      "one\n\n```\ntwo\nthree\n```\n\nfour\n",
    ],
    [
      "keeps the text before the selection",
      "one two\n\nthree\n",
      "two",
      "three",
      "one\n\n```\ntwo\nthree\n```\n",
    ],
    [
      "keeps the text after the selection",
      "one\n\nthree four\n",
      "one",
      "three",
      "```\none\nthree\n```\n\nfour\n",
    ],
    [
      "takes full paragraphs and the paragraphs between them",
      "a\n\none\n\ntwo\n\nthree\n\nz\n",
      "one",
      "three",
      "a\n\n```\none\ntwo\nthree\n```\n\nz\n",
    ],
    [
      "keeps the level of a heading that the selection cuts",
      "## one two\n\nthree four\n",
      "two",
      "three",
      "## one\n\n```\ntwo\nthree\n```\n\nfour\n",
    ],
    [
      "keeps the text of marks and links, and images as Markdown",
      "a **b** ![i](i.png)\n\n[l](u.md) c\n",
      "b",
      "l",
      "a\n\n```\nb ![i](i.png)\nl\n```\n\nc\n",
    ],
    [
      "stays in the quote",
      "> one two\n>\n> three four\n",
      "two",
      "three",
      "> one\n>\n> ```\n> two\n> three\n> ```\n>\n> four\n",
    ],
    [
      "keeps the rest of cut list items",
      "- a\n- one two\n- three four\n- z\n",
      "two",
      "three",
      "- a\n- one\n\n```\ntwo\nthree\n```\n\n- four\n- z\n",
    ],
    [
      "keeps inline math before the selection",
      "Let $x$ be real\n\nNext\n",
      "real",
      "Next",
      "Let $x$ be\n\n```\nreal\nNext\n```\n",
    ],
    [
      "keeps inline math after the selection",
      "one\n\nNext $y$ end\n",
      "one",
      "Next",
      "```\none\nNext\n```\n\n$y$ end\n",
    ],
    [
      "keeps inline math that touches the cuts",
      "$ab$ $cd$ one\n\ntwo $ef$ $gh$\n",
      "one",
      "two",
      "$ab$ $cd$\n\n```\none\ntwo\n```\n\n$ef$ $gh$\n",
    ],
  ])("%s", async (_name, markdown, from, to, expected) => {
    const editor = await backtick(markdown, from, to);

    expect(editor.markdown()).toBe(expected);
  });

  it.each([
    [
      "a list item loses its first paragraph",
      "one\n\n- two\n  - three\n",
      "one",
      "two",
    ],
    [
      "a table is cut",
      "| a | b |\n| - | - |\n| one | two |\n| c | d |\n",
      "one",
      "two",
    ],
    [
      "a table is cut from the text above it",
      "text\n\n| a | b |\n| - | - |\n| one | two |\n",
      "text",
      "one",
    ],
    ["a callout is cut", "> [!note] Title\n> one two\n", "Title", "one"],
  ])("changes nothing when %s", async (_name, markdown, from, to) => {
    const editor = await backtick(markdown, from, to);
    const unchanged = await start_typed_session(markdown);

    expect(editor.markdown()).toBe(unchanged.markdown());
    unchanged.destroy();
  });

  it("selects the code and is one undo step", async () => {
    const editor = await backtick("one two\n\nthree four\n", "two", "three");
    const { state } = editor.view;

    expect(
      state.doc.textBetween(state.selection.from, state.selection.to),
    ).toBe("two\nthree");
    undo(state, (tr) => {
      editor.view.dispatch(tr);
    });
    expect(editor.markdown()).toBe("one two\n\nthree four\n");
  });
});
