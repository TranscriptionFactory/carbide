/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { search_languages } from "$lib/features/editor/adapters/language_registry";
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

function click_first_language() {
  const row = document.querySelector(".CodeFenceLangPicker__item");
  if (!row) throw new Error("the fence picker shows no language");
  row.dispatchEvent(
    new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
  );
}

describe("search_languages ranking", () => {
  it.each([
    ["js", "javascript"],
    ["ts", "typescript"],
    ["r", "r"],
    ["c", "c"],
    ["d", "dart"],
    ["py", "python"],
    ["rb", "ruby"],
    ["rs", "rust"],
    ["sh", "bash"],
    ["shell", "bash"],
    ["shel", "bash"],
    ["yml", "yaml"],
    ["md", "markdown"],
    ["cs", "csharp"],
    ["c++", "cpp"],
    ["c#", "csharp"],
    ["golang", "go"],
    ["dockerfile", "docker"],
    ["text", ""],
    ["java", "java"],
    ["JS", "javascript"],
  ])("%s puts %s first", (query, id) => {
    expect(search_languages(query).all[0]?.id).toBe(id);
  });

  it("puts names that start with the query before names that contain it", () => {
    const ids = search_languages("s").all.map(({ id }) => id);

    expect(ids.indexOf("sql")).toBeLessThan(ids.indexOf("javascript"));
  });

  it("lists each language once", () => {
    const ids = search_languages("s").all.map(({ id }) => id);

    expect(new Set(ids).size).toBe(ids.length);
  });
});

describe("the code fence picker", () => {
  it.each([
    ["js", "javascript"],
    ["ts", "typescript"],
    ["r", "r"],
    ["c++", "cpp"],
    ["c#", "csharp"],
  ])("```%s and Enter make a %s block with the cursor in it", async (q, id) => {
    const editor = await open();

    editor.type("```" + q);
    editor.press("Enter");
    editor.type("x = 1");

    expect(editor.markdown()).toBe(`\`\`\`${id}\nx = 1\n\`\`\`\n`);
  });

  it("a click on a language puts the cursor in the block", async () => {
    const editor = await open();

    editor.type("```py");
    click_first_language();
    editor.type("x");

    expect(editor.markdown()).toBe("```python\nx\n```\n");
  });

  it("puts the cursor in the block when a paragraph follows", async () => {
    const editor = await open("\n\nnext\n");
    editor.view.dispatch(
      editor.view.state.tr.insert(
        0,
        editor.view.state.schema.node("paragraph"),
      ),
    );
    editor.cursor_at_start();

    editor.type("```js");
    editor.press("Enter");
    editor.type("x");

    expect(editor.markdown()).toBe("```javascript\nx\n```\n\nnext\n");
  });

  it("puts the cursor in the block in a quote", async () => {
    const editor = await open("> old\n");
    editor.select_text("old");
    editor.view.dispatch(editor.view.state.tr.deleteSelection());

    editor.type("```js");
    editor.press("Enter");
    editor.type("x");

    expect(editor.markdown()).toBe("> ```javascript\n> x\n> ```\n");
  });

  it.each([
    ["a bullet list", "- old\n"],
    ["a task list", "- [ ] old\n"],
    ["a list item with a nested list", "- old\n  - nested\n"],
    ["a list item in a quote", "> - old\n"],
  ])("puts the cursor in the block in %s", async (_name, markdown) => {
    const editor = await open(markdown);
    editor.select_text("old");
    editor.view.dispatch(editor.view.state.tr.deleteSelection());

    editor.type("```js");
    editor.press("Enter");
    editor.type("x");

    const { parent } = editor.view.state.selection.$from;
    expect(parent.type.name).toBe("code_block");
    expect(parent.textContent).toBe("x");
    const saved = editor.markdown();
    expect(serialize_markdown(parse_markdown(saved))).toBe(saved);
  });

  it("keeps the text after the cursor in the block", async () => {
    const editor = await open("run $x^2$ now\n");

    editor.type("```js");
    editor.press("Enter");

    expect(editor.markdown()).toBe("```javascript\nrun $x^2$ now\n```\n");
    expect(editor.view.state.selection.$from.parentOffset).toBe(0);
  });
});
