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

  it.each([
    ["(", "(foo ![i](i.png) $m$ bar)\n"],
    ['"', '"foo ![i](i.png) $m$ bar"\n'],
  ])("%s keeps the image and math after Select All", async (char, expected) => {
    const editor = await open("foo ![i](i.png) $m$ bar\n");
    editor.press("a", { ctrlKey: true });

    editor.type(char);

    expect(editor.markdown()).toBe(expected);
  });

  it("[[ keeps the image between the brackets", async () => {
    const editor = await open("a foo ![i](i.png) bar z\n");
    select_from_to(editor, "foo", "bar");

    editor.type("[[");

    expect(editor.markdown()).toContain("![i](i.png)");
  });
});
