/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { NodeSelection, TextSelection } from "prosemirror-state";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

const KEY_CODES = { ArrowLeft: 37, ArrowRight: 39 };

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function open(markdown: string) {
  session = await start_typed_session(markdown);
  return session;
}

function table(cell: string): string {
  return `| a |\n| --- |\n| ${cell} |\n`;
}

// A DOM event also reaches ProseMirror's built-in arrow handling, which runs
// after each plugin declines the key.
function press_arrow(
  editor: TypedEditorSession,
  key: keyof typeof KEY_CODES,
  modifiers: KeyboardEventInit = {},
) {
  editor.view.dom.dispatchEvent(
    new KeyboardEvent("keydown", {
      key,
      keyCode: KEY_CODES[key],
      bubbles: true,
      cancelable: true,
      ...modifiers,
    }),
  );
}

describe("an arrow key next to a line break in a table cell", () => {
  it("keeps the break that Enter made when ArrowLeft crosses it", async () => {
    const editor = await open(table("one"));
    editor.cursor_after("one");
    editor.press("Enter");
    editor.type("two");
    editor.cursor_before("two");

    press_arrow(editor, "ArrowLeft");

    const { selection } = editor.view.state;
    expect(selection).toBeInstanceOf(TextSelection);
    expect(selection.empty).toBe(true);
    expect(selection.$from.nodeBefore?.text).toBe("one");

    editor.type("x");
    expect(editor.markdown()).toBe(table("onex<br>two"));
  });

  it.each([{}, { ctrlKey: true }, { altKey: true }])(
    "crosses the break with ArrowRight %o",
    async (modifiers) => {
      const editor = await open(table("one<br>two"));
      editor.cursor_after("one");

      press_arrow(editor, "ArrowRight", modifiers);
      editor.type("x");

      expect(editor.markdown()).toBe(table("one<br>xtwo"));
    },
  );

  it.each([{ ctrlKey: true }, { altKey: true }])(
    "crosses the break with ArrowLeft %o",
    async (modifiers) => {
      const editor = await open(table("one<br>two"));
      editor.cursor_before("two");

      press_arrow(editor, "ArrowLeft", modifiers);
      editor.type("x");

      expect(editor.markdown()).toBe(table("onex<br>two"));
    },
  );

  it("crosses one break at a time", async () => {
    const editor = await open(table("one<br><br>two"));
    editor.cursor_before("two");

    press_arrow(editor, "ArrowLeft");
    editor.type("x");

    expect(editor.markdown()).toBe(table("one<br>x<br>two"));
  });

  it("crosses the break in a header cell", async () => {
    const editor = await open("| one<br>two |\n| --- |\n| c |\n");
    editor.cursor_after("one");

    press_arrow(editor, "ArrowRight");
    editor.type("x");

    expect(editor.markdown()).toContain("| one<br>xtwo |");
  });

  it("extends a selection over the break with Shift", async () => {
    const editor = await open(table("one<br>two"));
    editor.cursor_after("one");

    press_arrow(editor, "ArrowRight", { shiftKey: true });

    const { selection } = editor.view.state;
    expect(selection).toBeInstanceOf(TextSelection);
    expect(selection.to - selection.from).toBe(1);
  });

  it("leaves the arrow key to the browser inside the text", async () => {
    const editor = await open(table("one<br>two"));
    editor.cursor_after("on");
    const before = editor.view.state.selection;

    press_arrow(editor, "ArrowRight");

    expect(editor.view.state.selection.eq(before)).toBe(true);
  });

  it("still selects other raw inline content in a cell", async () => {
    const editor = await open(table("one[](https://x)two"));
    editor.cursor_after("one");

    press_arrow(editor, "ArrowRight");

    expect(editor.view.state.selection).toBeInstanceOf(NodeSelection);
  });
});

describe("an arrow key next to a line break outside a table", () => {
  it("still selects the break, and the note saves unchanged", async () => {
    const markdown = "one<br>two\n";
    const editor = await open(markdown);
    editor.cursor_after("one");

    press_arrow(editor, "ArrowRight");

    expect(editor.view.state.selection).toBeInstanceOf(NodeSelection);
    expect(editor.markdown()).toBe(markdown);
  });
});
