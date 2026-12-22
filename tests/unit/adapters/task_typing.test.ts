/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { parse_markdown } from "$lib/features/editor/adapters/markdown_pipeline";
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

describe("typing a task marker", () => {
  it.each([
    ["- [ ] buy milk", "- [ ] buy milk\n"],
    ["- [x] buy milk", "- [x] buy milk\n"],
    ["- [X] buy milk", "- [x] buy milk\n"],
    ["* [ ] buy milk", "- [ ] buy milk\n"],
    ["1. [ ] buy milk", "1. [ ] buy milk\n"],
  ])("%s saves as a task", async (typed, saved) => {
    const editor = await open("");
    editor.cursor_at_start();

    editor.type(typed);

    expect(editor.markdown()).toBe(saved);
  });

  it("gives the document that a reload gives", async () => {
    const editor = await open("");
    editor.cursor_at_start();

    editor.type("- [ ] buy milk");

    const reloaded = parse_markdown(editor.markdown()).firstChild;
    expect(editor.view.state.doc.firstChild?.toJSON()).toEqual(
      reloaded?.toJSON(),
    );
  });

  it("makes a task from a new item of a bullet list", async () => {
    const editor = await open("- one\n");
    editor.cursor_after("one");

    editor.press("Enter");
    editor.type("[ ] typed in bullet");

    expect(editor.markdown()).toBe("- one\n- [ ] typed in bullet\n");
  });

  it("keeps the text of an item when typed before it", async () => {
    const editor = await open("- one\n- two\n");
    editor.cursor_before("two");

    editor.type("[ ] ");

    expect(editor.markdown()).toBe("- one\n- [ ] two\n");
  });

  it("keeps nested items", async () => {
    const editor = await open("- one\n  - two\n");
    editor.cursor_before("one");

    editor.type("[x] ");

    expect(editor.markdown()).toBe("- [x] one\n  - two\n");
  });

  it.each([
    ["in a paragraph outside a list", "one\n", "one"],
    ["in the second paragraph of an item", "- one\n\n  two\n", "two"],
    ["in an item that is a task", "- [x] one\n", "one"],
  ])("stays text %s", async (_name, markdown, text) => {
    const editor = await open(markdown);
    editor.cursor_before(text);

    editor.type("[ ] ");

    expect(editor.view.state.doc.textContent).toContain(`[ ] ${text}`);
  });

  it("returns to the typed text with Backspace", async () => {
    const editor = await open("- one\n");
    editor.cursor_before("one");

    editor.type("[ ] ");
    editor.press("Backspace");

    expect(editor.view.state.doc.textContent).toBe("[ ] one");
    expect(
      editor.view.state.doc.firstChild?.firstChild?.attrs["checked"],
    ).toBeNull();
  });

  it("keeps the text after a marker that is completed in place", async () => {
    const editor = await open("");
    editor.cursor_at_start();
    editor.view.dispatch(editor.view.state.tr.insertText("- [ ]buy milk"));
    editor.cursor_before("buy");

    editor.type(" ");

    expect(editor.markdown()).toBe("- [ ] buy milk\n");
  });
});

describe("Enter in a task", () => {
  it.each([
    ["- [x] one\n", "- [x] one\n- [ ] two\n"],
    ["- [ ] one\n", "- [ ] one\n- [ ] two\n"],
    ["- [-] one\n", "- [-] one\n- [ ] two\n"],
    ["- one\n", "- one\n- two\n"],
  ])("at the end of %j starts an item that is not done", async (from, to) => {
    const editor = await open(from);
    editor.cursor_after("one");

    editor.press("Enter");
    editor.type("two");

    expect(editor.markdown()).toBe(to);
  });

  it("in the text of a done task leaves the second part not done", async () => {
    const editor = await open("- [x] onetwo\n");
    editor.cursor_after("one");

    editor.press("Enter");

    expect(editor.markdown()).toBe("- [x] one\n- [ ] two\n");
  });

  it("is undone in one step", async () => {
    const editor = await open("- [x] one\n");
    editor.cursor_after("one");

    editor.press("Enter");
    editor.press("z", { ctrlKey: true });

    expect(editor.markdown()).toBe("- [x] one\n");
  });

  it("in an empty task leaves the list", async () => {
    const editor = await open("- [x] one\n");
    editor.cursor_after("one");

    editor.press("Enter");
    editor.press("Enter");
    editor.type("after");

    expect(editor.markdown()).toBe("- [x] one\n\nafter\n");
  });
});
