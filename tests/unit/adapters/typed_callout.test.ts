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

async function open(markdown = "") {
  session = await start_typed_session(markdown);
  session.cursor_at_start();
  return session;
}

function callout_in(editor: TypedEditorSession) {
  const node = editor.view.state.doc.firstChild;
  expect(node?.type.name).toBe("callout");
  return node;
}

describe("a callout that the user types", () => {
  it.each([
    ["a title", "> [!note] My title", "> [!note] My title\n> body\n"],
    ["no title", "> [!note]", "> [!note]\n> body\n"],
    ["a color", "> [!tip|red] Hot", "> [!tip|red] Hot\n> body\n"],
    ["a + marker", "> [!tip]+ Open", "> [!tip]+ Open\n> body\n"],
    ["an uppercase type", "> [!WARNING] Hot", "> [!WARNING] Hot\n> body\n"],
    ["an unknown type", "> [!recipe] Soup", "> [!recipe] Soup\n> body\n"],
    ["an unknown type alone", "> [!recipe]", "> [!recipe]\n> body\n"],
    ["other metadata", "> [!note|right] x", "> [!note|right] x\n> body\n"],
  ])("with %s takes its body after Enter", async (_name, typed, saved) => {
    const editor = await open();

    editor.type(typed);
    editor.press("Enter");
    editor.type("body");

    expect(callout_in(editor)?.attrs["folded"]).toBe(false);
    expect(editor.markdown()).toBe(saved);
    expect(serialize_markdown(parse_markdown(saved))).toBe(saved);
  });

  it("becomes a callout before Enter, so a click elsewhere keeps it", async () => {
    const editor = await open();

    editor.type("> [!note] My title");

    expect(callout_in(editor)?.firstChild?.textContent).toBe("My title");
  });

  it.each([
    ["a title", "> [!tip]- More", "> [!tip]- More\n>\n\nafter\n"],
    ["no title", "> [!tip]-", "> [!tip]-\n>\n\nafter\n"],
  ])(
    "with a - marker and %s folds, and Enter leaves the hidden body",
    async (_name, typed, saved) => {
      const editor = await open();

      editor.type(typed);
      editor.press("Enter");
      editor.type("after");

      expect(callout_in(editor)?.attrs["folded"]).toBe(true);
      expect(callout_in(editor)?.lastChild?.textContent).toBe("");
      expect(editor.markdown()).toBe(saved);
    },
  );

  it.each([
    ["> [!note] Title", "> [!note] Title\n", false],
    ["> [!note]+ Title", "> [!note]+ Title\n", false],
    ["> [!note]- Title", "> [!note]- Title\n", true],
  ])(
    "%s keeps its marker after a save and a load",
    async (typed, line, fold) => {
      const editor = await open();
      editor.type(typed);
      const saved = editor.markdown();

      expect(callout_in(editor)?.attrs["folded"]).toBe(fold);
      expect(saved.startsWith(line)).toBe(true);
      const loaded = parse_markdown(saved);
      expect(loaded.firstChild?.attrs["folded"]).toBe(fold);
      expect(serialize_markdown(loaded)).toBe(saved);
    },
  );

  it("keeps the text that follows the marker as the title", async () => {
    const editor = await open("> buy **milk** at [shop](https://a.example)\n");
    editor.cursor_before("buy");

    editor.type("[!note] ");

    expect(editor.markdown()).toBe(
      "> [!note] buy **milk** at [shop](https://a.example)\n>\n",
    );
  });

  it("keeps the other blocks of the quote as the body", async () => {
    const editor = await open("> [!note\n>\n> - one\n> - two\n");
    editor.cursor_after("[!note");

    editor.type("]");
    editor.press("Enter");
    editor.type("first");

    expect(editor.markdown()).toBe("> [!note]\n> first\n>\n> - one\n> - two\n");
  });

  it("moves the text after the cursor to the body on Enter", async () => {
    const editor = await open("> tail\n");
    editor.cursor_before("tail");

    editor.type("[!note]");
    editor.press("Enter");

    expect(editor.markdown()).toBe("> [!note]\n> tail\n");
  });

  it.each([
    [
      "with a second line",
      "> one\n> two\n>\n> three\n",
      "> [!note] one\n> two\n>\n> three\n",
    ],
    [
      "with a hard break",
      "> one\\\n> two\n>\n> three\n",
      "> [!note] one\n> two\n>\n> three\n",
    ],
    [
      "with marks over the break",
      "> one **a\n> b** two\n> three\n",
      "> [!note] one **a**\n> **b** two\n> three\n",
    ],
    [
      "with a second line and a list",
      "> one\n> two\n>\n> - three\n",
      "> [!note] one\n> two\n>\n> - three\n",
    ],
  ])("takes only the first line of a quote %s", async (_n, before, after) => {
    const editor = await open(before);
    editor.cursor_before("one");

    editor.type("[!note] ");

    expect(editor.markdown()).toBe(after);
    expect(serialize_markdown(parse_markdown(after))).toBe(after);
  });

  it("does not take the second line as the title at a space", async () => {
    const editor = await open("> [!note\n> two\n");
    editor.cursor_after("[!note");

    editor.type("] ");

    expect(callout_in(editor)?.firstChild?.textContent).toBe("Note");
    expect(editor.markdown()).toBe("> [!note]\n> two\n");
  });

  it("starts the body at the second line on Enter", async () => {
    const editor = await open("> [!note\n> two\n>\n> three\n");
    editor.cursor_after("[!note");

    editor.type("]");
    editor.press("Enter");

    expect(callout_in(editor)?.lastChild?.firstChild?.textContent).toBe("two");
    expect(editor.markdown()).toBe("> [!note]\n> two\n>\n> three\n");
  });

  it("works in the body of a callout", async () => {
    const editor = await open("> [!note] Outer\n> x\n");
    editor.select_text("x");
    editor.view.dispatch(editor.view.state.tr.deleteSelection());

    editor.type("> [!tip] Inner");
    editor.press("Enter");
    editor.type("body");

    expect(editor.markdown()).toBe(
      "> [!note] Outer\n> > [!tip] Inner\n> > body\n",
    );
  });

  it("can be undone", async () => {
    const editor = await open();
    editor.type("> [!note]");

    editor.press("Enter");
    editor.press("z", { ctrlKey: true });

    expect(editor.view.state.doc.firstChild?.type.name).toBe("blockquote");
    expect(editor.view.state.doc.textContent).toBe("[!note]");
  });
});

describe("text that is not a callout", () => {
  it.each([
    ["a quote", "> plain"],
    ["a marker outside a quote", "[!note] x"],
    ["a marker after other text", "> see [!note] x"],
  ])("%s stays as it is", async (_name, typed) => {
    const editor = await open();

    editor.type(typed);
    editor.press("Enter");

    expect(editor.view.state.doc.firstChild?.type.name).not.toBe("callout");
  });

  it("a marker in the second paragraph of a quote stays text", async () => {
    const editor = await open("> one\n>\n> two\n");
    editor.cursor_before("two");

    editor.type("[!note] ");
    editor.press("Enter");

    expect(editor.view.state.doc.firstChild?.type.name).toBe("blockquote");
  });
});

describe("a new callout from the slash menu", () => {
  it.each(["note", "warning", "tip", "important", "example"])(
    "/callout-%s opens and saves no fold marker",
    async (type) => {
      const editor = await open();

      editor.type(`/callout-${type}`);
      editor.press("Enter");

      expect(callout_in(editor)?.attrs["folded"]).toBe(false);
      expect(editor.markdown()).toMatch(new RegExp(`^> \\[!${type}\\]\\n`));
    },
  );

  it("takes a title, Enter and the body", async () => {
    const editor = await open();

    editor.type("/callout-tip");
    editor.press("Enter");
    editor.type("My title");
    editor.press("Enter");
    editor.type("body");

    expect(editor.markdown()).toBe("> [!tip] My title\n> body\n");
  });

  it("an existing [!note]- still opens folded", async () => {
    const editor = await open("> [!note]- Old\n> body\n");

    expect(callout_in(editor)?.attrs["folded"]).toBe(true);
    expect(editor.markdown()).toBe("> [!note]- Old\n> body\n");
  });
});
