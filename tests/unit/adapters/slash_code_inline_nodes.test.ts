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

async function run_code_before(markdown: string) {
  session = await start_typed_session(markdown);
  session.cursor_at_start();
  session.type("/code");
  session.press("Enter");
  return session;
}

describe("/code before a line", () => {
  it.each([
    ["inline math", "area $x^2$ here\n", "area $x^2$ here"],
    ["an image", "see ![cat](a.png) here\n", "see ![cat](a.png) here"],
    ["a sized image", "see ![cat|200](a.png)\n", "see ![cat|200](a.png)"],
    ["a hard break", "one\\\ntwo\n", "one\ntwo"],
    ["only an image", "![cat](a.png)\n", "![cat](a.png)"],
    ["two nodes", "$a$ and $b$\n", "$a$ and $b$"],
    ["plain text", "a_b * c\n", "a_b * c"],
  ])("keeps %s", async (_name, markdown, code) => {
    const editor = await run_code_before(markdown);
    const saved = editor.markdown();

    expect(editor.view.state.doc.firstChild?.type.name).toBe("code_block");
    expect(editor.view.state.doc.firstChild?.textContent).toBe(code);
    expect(serialize_markdown(parse_markdown(saved))).toBe(saved);
    expect(editor.view.state.selection.$from.parentOffset).toBe(0);
  });

  it("puts the block after a callout and leaves its title in place", async () => {
    const markdown = "> [!note] Title $x^2$\n> body\n";
    session = await start_typed_session(markdown);
    session.cursor_before("Title");
    session.type("/code");
    session.press("Enter");

    expect(session.markdown()).toBe(`${markdown}\n\`\`\`\n\`\`\`\n`);
  });

  it("gives the line back with undo", async () => {
    const editor = await run_code_before("area $x^2$ here\n");

    for (let step = 0; step < 12; step++) editor.press("z", { ctrlKey: true });

    expect(editor.markdown()).toBe("area $x^2$ here\n");
  });
});
