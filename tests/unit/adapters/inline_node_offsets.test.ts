/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TextSelection } from "prosemirror-state";
import { set_at_palette_suggestions } from "$lib/features/editor/adapters/at_palette_plugin";
import { extract_at_trigger } from "$lib/features/editor/adapters/at_palette_plugin";
import { extract_slash_query_from_state } from "$lib/features/editor/adapters/slash_command_plugin";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

const NODES = [
  ["inline math", "$x^2$"],
  ["an image", "![a](b.png)"],
  ["a hard break", "one\\\ntwo"],
  ["a footnote reference", "one[^1]"],
  ["inline HTML", "<kbd>k</kbd>"],
  ["plain text", "one"],
];

async function open_after(node: string) {
  session = await start_typed_session(`${node} see\n\n[^1]: note\n`, {
    on_at_palette_command_execute: vi.fn(),
  });
  session.cursor_after(" see");
  return session;
}

function first_line(editor: TypedEditorSession): string {
  return editor.markdown().split("\n\n")[0] ?? "";
}

describe.each(NODES)("after %s", (_name, node = "") => {
  it("an arrow replaces only its own characters", async () => {
    const editor = await open_after(node);
    editor.type(" -->");
    expect(first_line(editor)).toBe(`${node} see →`);
  });

  it("an emoji code replaces only its own characters", async () => {
    const editor = await open_after(node);
    editor.type(" :smile:");
    expect(first_line(editor)).toBe(`${node} see 😄`);
  });

  it("an @ palette item replaces only the query", async () => {
    const editor = await open_after(node);
    editor.type(" @t:pro");
    set_at_palette_suggestions(editor.view, "tags", [
      { category: "tags", tag: "project", count: 1 },
    ]);
    editor.press("Enter");
    expect(first_line(editor)).toBe(`${node} see #project`);
  });
});

describe("a trigger beside an image", () => {
  it("the @ palette starts at the @ right after the image", async () => {
    session = await start_typed_session("one ![a](b.png)\n");
    const { view } = session;
    const line_end = (view.state.doc.firstChild?.nodeSize ?? 0) - 1;
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, line_end),
      ),
    );
    session.type("@to");
    const { state } = view;

    const from = extract_at_trigger(state)?.from ?? -1;

    expect(state.doc.textBetween(from, from + 1)).toBe("@");
  });

  it("an image in the query closes the @ palette", async () => {
    session = await start_typed_session("say @t ![a](b.png) x\n");
    session.cursor_after(" x");

    expect(extract_at_trigger(session.view.state)).toBeNull();
  });

  it.each([
    ["an image", "![a](b.png)"],
    ["inline math", "$x$"],
  ])("a slash after %s opens no menu", async (_name, node) => {
    session = await start_typed_session(`${node} /h1\n`);
    session.cursor_after("/h1");

    expect(extract_slash_query_from_state(session.view.state)).toBeNull();
  });
});
