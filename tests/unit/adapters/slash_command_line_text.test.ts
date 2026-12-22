/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import { create_commands } from "$lib/features/editor/adapters/slash_command_plugin";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

const LINE = "buy milk today";

let view: EditorView | null = null;
let session: TypedEditorSession | null = null;

afterEach(() => {
  view?.destroy();
  view = null;
  session?.destroy();
  session = null;
});

function run_before_line(command_id: string, markdown = LINE): EditorView {
  const command = create_commands().find(({ id }) => id === command_id);
  if (!command) throw new Error(`command "${command_id}" not found`);
  const mounted = new EditorView(document.createElement("div"), {
    state: EditorState.create({ doc: parse_markdown(markdown) }),
  });
  view = mounted;
  const from = TextSelection.atStart(mounted.state.doc).from;
  mounted.dispatch(mounted.state.tr.insertText("/query", from));
  mounted.dispatch(
    mounted.state.tr.setSelection(
      TextSelection.create(mounted.state.doc, from + "/query".length),
    ),
  );
  command.insert(mounted, from);
  return mounted;
}

function saved(editor: EditorView): string {
  return serialize_markdown(editor.state.doc);
}

describe("a slash command before the text of a line", () => {
  it.each(create_commands().map(({ id }) => id))(
    "%s keeps the text and removes the query",
    (id) => {
      const editor = run_before_line(id);

      expect(editor.state.doc.textContent.split(LINE)).toHaveLength(2);
      expect(editor.state.doc.textContent).not.toContain("/query");
      expect(() => {
        editor.state.doc.check();
      }).not.toThrow();
    },
  );

  it.each([
    ["bullet", `- ${LINE}\n`],
    ["ordered", `1. ${LINE}\n`],
    ["todo", `- [ ] ${LINE}\n`],
    ["blockquote", `> ${LINE}\n`],
    ["callout-note", `> [!note]+\n> ${LINE}\n`],
    ["divider", `---\n\n${LINE}\n`],
    ["math", `$$\n$$\n\n${LINE}\n`],
    ["backlinks", `\`\`\`backlinks\n\`\`\`\n\n${LINE}\n`],
    ["table", `| Col 1 | Col 2 |\n| --- | --- |\n|  |  |\n\n${LINE}\n`],
    [
      "collapsible",
      `<details open>\n<summary>Details</summary>\n\n${LINE}\n\n</details>\n`,
    ],
  ])("%s saves the line in stable Markdown", (id, expected) => {
    const markdown = saved(run_before_line(id));

    expect(markdown).toBe(expected);
    expect(serialize_markdown(parse_markdown(markdown))).toBe(expected);
  });

  it.each([
    ["bullet", "- buy **milk** and $x^2$ from [[Shop]]\n"],
    ["divider", "---\n\nbuy **milk** and $x^2$ from [[Shop]]\n"],
  ])("%s keeps marks, math and links", (id, expected) => {
    const editor = run_before_line(
      id,
      "buy **milk** and $x^2$ from [[Shop]]\n",
    );

    expect(saved(editor)).toBe(expected);
  });

  it.each([
    ["divider", `---\n\n## ${LINE}\n`],
    ["blockquote", `> ## ${LINE}\n`],
    ["bullet", `- ${LINE}\n`],
  ])("%s before a heading keeps its text", (id, expected) => {
    expect(saved(run_before_line(id, `## ${LINE}\n`))).toBe(expected);
  });

  it.each(["bullet", "blockquote", "divider"])(
    "%s puts the cursor before the text",
    (id) => {
      const { $from } = run_before_line(id).state.selection;

      expect($from.parent.textContent).toBe(LINE);
      expect($from.parentOffset).toBe(0);
    },
  );
});

describe("typed in the full editor", () => {
  async function open(markdown: string) {
    session = await start_typed_session(markdown);
    return session;
  }

  it("/bullet and Enter turns the line into a list item", async () => {
    const editor = await open(`${LINE}\n`);
    editor.cursor_at_start();

    editor.type("/bullet");
    editor.press("Enter");

    expect(editor.markdown()).toBe(`- ${LINE}\n`);
  });

  it("--- before text stays text", async () => {
    const editor = await open(`${LINE}\n`);
    editor.cursor_at_start();

    editor.type("---");

    expect(editor.view.state.doc.firstChild?.type.name).toBe("paragraph");
    expect(editor.view.state.doc.textContent).toContain(LINE);
  });

  it("--- on an empty line makes a divider", async () => {
    const editor = await open("");
    editor.cursor_at_start();

    editor.type("---");

    expect(editor.view.state.doc.firstChild?.type.name).toBe("hr");
  });
});
