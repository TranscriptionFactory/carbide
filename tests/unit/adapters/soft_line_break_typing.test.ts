/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import type { EditorSession } from "$lib/features/editor/ports";

let root: HTMLElement;
let session: EditorSession;
let view: EditorView;

async function start(initial_markdown: string): Promise<void> {
  session = await create_prosemirror_editor_port().start_session({
    root,
    initial_markdown,
    note_path: "test.md",
    vault_id: null,
    syntax_reveal_enabled: true,
    events: {
      on_markdown_change: vi.fn(),
      on_dirty_state_change: vi.fn(),
      on_cursor_change: vi.fn(),
    },
  });
  const session_view = session.get_view?.();
  if (!session_view) throw new Error("session has no view");
  view = session_view;
}

function place_caret(text: string): void {
  let found = -1;
  view.state.doc.descendants((node, pos) => {
    const index = node.isText ? (node.text ?? "").indexOf(text) : -1;
    if (found < 0 && index >= 0) found = pos + index;
  });
  if (found < 0) throw new Error(`text not found: ${text}`);
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, found)),
  );
}

function caret_text_node(): { node: Text; offset: number } {
  const caret = view.state.selection.from;
  const walker = document.createTreeWalker(view.dom, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode as Text;
    const offset = caret - view.posAtDOM(node, 0);
    if (offset >= 0 && offset < node.length) return { node, offset };
  }
  throw new Error("the caret is not in a text node");
}

// The browser edits the text node itself, and ProseMirror reads the change back
// from the DOM. A dispatched insertText does not take that path.
async function edit_in_browser(
  text: string,
  edit: (node: Text, offset: number) => number,
): Promise<void> {
  place_caret(text);
  const { node, offset } = caret_text_node();
  const caret = edit(node, offset);
  document.getSelection()?.collapse(node, caret);
  await new Promise((resolve) => setTimeout(resolve, 50));
}

function type_before(text: string, typed: string): Promise<void> {
  return edit_in_browser(text, (node, offset) => {
    node.insertData(offset, typed);
    return offset + typed.length;
  });
}

function delete_before(text: string): Promise<void> {
  return edit_in_browser(text, (node, offset) => {
    node.deleteData(offset - 1, 1);
    return offset - 1;
  });
}

beforeEach(() => {
  Range.prototype.getClientRects = () =>
    [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 1, 1);
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  session.destroy();
  root.remove();
  vi.unstubAllGlobals();
});

describe("an edit in a paragraph with soft line breaks", () => {
  it.each([
    ["at the start", "one\ntwo\n", "one", "Zone\ntwo\n"],
    ["inside the first line", "one\ntwo\n", "ne", "oZne\ntwo\n"],
    ["before the line break", "one\ntwo\n", "\ntwo", "oneZ\ntwo\n"],
    ["after the line break", "one\ntwo\n", "two", "one\nZtwo\n"],
    ["between two line breaks", "one\ntwo\nsix\n", "wo", "one\ntZwo\nsix\n"],
    ["in bold text", "one\n**two**\nsix\n", "wo", "one\n**tZwo**\nsix\n"],
    ["after bold text", "one\n**two**\nsix\n", "ix", "one\n**two**\nsZix\n"],
    ["in a list item", "- one\n  two\n", "one", "- Zone\n  two\n"],
    ["in a quote", "> one\n> two\n", "wo", "> one\n> tZwo\n"],
  ])("keeps each line end when a letter is typed %s", async (...row) => {
    const [, source, before, expected] = row;
    await start(source);

    await type_before(before, "Z");

    expect(session.get_markdown()).toBe(expected);
  });

  it("keeps each line end when a letter is deleted", async () => {
    await start("one\ntwo\nsix\n");

    await delete_before("wo");

    expect(session.get_markdown()).toBe("one\nwo\nsix\n");
  });
});

const TABLE = "| a | b |\n| --- | --- |\n| one<br>two | c |\n";

describe("an edit changes only the edited text", () => {
  it.each([
    ["a paragraph", "one\ntwo\n"],
    ["a list item", "- one\n  two\n- six\n"],
    ["a quote", "> one\n> two\n"],
    ["a table cell with a line break", TABLE],
    ["a heading", "# one two\n\nsix\nten\n"],
    ["a code block", "```js\none\n  two\n\nsix\n```\n"],
    ["a paragraph with two spaces in sequence", "one  six\ntwo  ten\n"],
  ])("in %s", async (_name, source) => {
    await start(source);
    expect(session.get_markdown()).toBe(source);

    await type_before("wo", "Z");
    expect(session.get_markdown()).toBe(source.replace("two", "tZwo"));

    await delete_before("wo");
    expect(session.get_markdown()).toBe(source);

    await delete_before("wo");
    expect(session.get_markdown()).toBe(source.replace("two", "wo"));
  });
});

function paste(data: Record<string, string>): void {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      types: Object.keys(data),
      items: [],
      files: [],
      getData: (type: string) => data[type] ?? "",
    },
  });
  view.dom.dispatchEvent(event);
}

describe("a paste into a paragraph with a soft line break", () => {
  it.each([
    [
      "HTML with source line ends",
      { "text/html": "<p>alpha\n    beta</p>\n\n<p>gamma</p>" },
      "one\n\nalpha beta\n\ngamma\n\ntwo\n",
    ],
    [
      "HTML with a list",
      {
        "text/html": "<ul>\n  <li>alpha\n  beta</li>\n  <li>gamma</li>\n</ul>",
      },
      "one\n\n- alpha beta\n- gamma\n\ntwo\n",
    ],
    [
      "HTML with a line break",
      { "text/html": "alpha<br>\n  beta" },
      "one\nalpha\\\nbetatwo\n",
    ],
    [
      "a copy from the editor",
      {
        "text/html": '<p data-pm-slice="1 1 []">alpha\nbeta</p><p>gamma</p>',
      },
      "one\nalpha\nbeta\n\ngammatwo\n",
    ],
    [
      "a copy from the editor with the wrapper of the Windows clipboard",
      {
        "text/html":
          '<html>\r\n<body>\r\n<!--StartFragment--><p data-pm-slice="1 1 []">alpha\r\nbeta</p><p>gamma</p><!--EndFragment-->\r\n</body>\r\n</html>',
      },
      "one\nalpha\nbeta\n\ngammatwo\n",
    ],
    [
      "one line of plain text",
      { "text/plain": "alpha  beta" },
      "one\nalpha  betatwo\n",
    ],
    [
      "plain text with line ends",
      { "text/plain": "alpha\nbeta\n\ngamma" },
      "one\n\nalpha\nbeta\n\ngamma\n\ntwo\n",
    ],
  ])("reads %s", async (_name, data: Record<string, string>, expected) => {
    await start("one\ntwo\n");
    place_caret("two");

    vi.stubGlobal("navigator", {
      clipboard: { readText: () => Promise.resolve(data["text/plain"] ?? "") },
    });
    paste(data);
    await Promise.resolve();
    await Promise.resolve();

    expect(session.get_markdown()).toBe(expected);
  });
});
