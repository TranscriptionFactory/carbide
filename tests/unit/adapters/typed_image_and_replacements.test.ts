/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { schema } from "$lib/features/editor/adapters/schema";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function open(source: string, syntax_reveal_enabled = true) {
  session = await start_typed_session(
    source,
    {},
    undefined,
    syntax_reveal_enabled,
  );
  return session;
}

function image_sources(editor: TypedEditorSession): string[] {
  const sources: string[] = [];
  editor.view.state.doc.descendants((node) => {
    if (["image", "image-block"].includes(node.type.name))
      sources.push(String(node.attrs["src"]));
  });
  return sources;
}

const URL = "https://d.example/a.png";

describe("an image typed one key at a time", () => {
  it("keeps the full source inside a line", async () => {
    const editor = await open("text end\n");
    editor.cursor_after("end");
    editor.type(` ![d](${URL})`);

    expect(image_sources(editor)).toEqual([URL]);
    editor.type(" more");
    expect(editor.markdown()).toBe(`text end ![d](${URL}) more\n`);
  });

  it("keeps the full source and the width on its own line", async () => {
    const editor = await open("\n");
    editor.cursor_at_start();
    editor.type(`![d|200](${URL})`);

    expect(image_sources(editor)).toEqual([URL]);
    expect(editor.markdown()).toBe(`![d|200](${URL})\n`);
  });

  it("makes no image while the cursor is between the parentheses", async () => {
    const editor = await open("text end\n");
    editor.cursor_after("end");
    editor.type(" ![d](a.pn");

    expect(image_sources(editor)).toEqual([]);
    editor.type("g)");
    expect(image_sources(editor)).toEqual(["a.png"]);
  });

  it("makes the image when typing goes on after the cursor left the source", async () => {
    const editor = await open("text end\n");
    editor.cursor_after("end");
    editor.type(" ![d](a.png");
    editor.cursor_after("a.png)");
    editor.type(" z");

    expect(image_sources(editor)).toEqual(["a.png"]);
    expect(editor.markdown()).toBe("text end ![d](a.png) z\n");
  });

  it("keeps an image that is before the typed one", async () => {
    const editor = await open("![p](p.png) end\n");
    editor.cursor_after("end");
    editor.type(" ![d](a.png)");

    expect(image_sources(editor)).toEqual(["p.png", "a.png"]);
  });

  it("keeps the image source in code as text", async () => {
    const editor = await open("text end\n");
    editor.cursor_after("end");
    editor.type(" `![d](a.png)` z");

    expect(image_sources(editor)).toEqual([]);
    expect(editor.markdown()).toBe("text end `![d](a.png)` z\n");
  });
});

describe("an arrow or an emoji typed in marked text", () => {
  it.each([
    ["bold", "**", "**"],
    ["italic", "*", "*"],
    ["struck", "~~", "~~"],
    ["highlighted", "==", "=="],
  ])("stays %s", async (_name, open_mark, close_mark) => {
    const editor = await open(`x ${open_mark}one two${close_mark} y\n`, false);
    editor.cursor_after("one");
    editor.type(" --> a :smile: b");

    expect(editor.markdown()).toBe(
      `x ${open_mark}one → a 😄 b two${close_mark} y\n`,
    );
  });

  it("keeps the mark that a command turned on for the next text", async () => {
    const editor = await open("one\n");
    editor.cursor_after("one");
    editor.type(" --");
    const { state, dispatch } = editor.view;
    dispatch(state.tr.addStoredMark(schema.marks.strong.create()));
    editor.type(">");

    expect(editor.markdown()).toBe("one **→**\n");
  });

  it("adds no mark in plain text beside bold text", async () => {
    const editor = await open("**one** two\n");
    editor.cursor_after("two");
    editor.type(" --> :smile:");

    expect(editor.markdown()).toBe("**one** two → 😄\n");
  });
});
