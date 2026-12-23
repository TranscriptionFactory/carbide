/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { NodeSelection } from "prosemirror-state";
import {
  is_block_command_active,
  is_command_available,
  link_selection_state,
  apply_link,
  toggle_format,
  type FormattingCommand,
} from "$lib/features/editor/adapters/formatting_toolbar_commands";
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

function select_all(editor: TypedEditorSession) {
  expect(editor.press("a", { ctrlKey: true })).toBe(true);
}

const TWO = "one\n\ntwo\n";

describe("a toolbar button after Ctrl+A", () => {
  it.each<[FormattingCommand, string]>([
    ["bold", "**one**\n\n**two**\n"],
    ["italic", "*one*\n\n*two*\n"],
    ["strikethrough", "~~one~~\n\n~~two~~\n"],
    ["code", "`one`\n\n`two`\n"],
    ["highlight", "==one==\n\n==two==\n"],
    ["heading1", "# one\n\n# two\n"],
    ["heading2", "## one\n\n## two\n"],
    ["heading3", "### one\n\n### two\n"],
    ["blockquote", "> one\n>\n> two\n"],
    ["bullet_list", "- one\n- two\n"],
    ["ordered_list", "1. one\n2. two\n"],
    ["task_list", "- [ ] one\n- [ ] two\n"],
    ["code_block", "```\none\n```\n\n```\ntwo\n```\n"],
  ])("%s changes each paragraph", async (command, after) => {
    const editor = await open(TWO);
    select_all(editor);

    expect(is_command_available(command, editor.view)).toBe(true);
    expect(toggle_format(command, editor.view)).toBe(true);

    editor.view.state.doc.check();
    expect(editor.markdown()).toBe(after);
  });

  it.each<FormattingCommand>(["undo", "redo", "table", "horizontal_rule"])(
    "%s does not throw",
    async (command) => {
      const editor = await open(TWO);
      select_all(editor);

      expect(() => toggle_format(command, editor.view)).not.toThrow();
      editor.view.state.doc.check();
    },
  );

  it("link links each paragraph", async () => {
    const editor = await open(TWO);
    select_all(editor);

    expect(link_selection_state(editor.view).can_edit).toBe(true);
    apply_link(editor.view, "https://a.example");

    expect(editor.markdown()).toBe(
      "[one](https://a.example)\n\n[two](https://a.example)\n",
    );
  });

  it.each<[FormattingCommand, string]>([
    ["bullet_list", "- one\n- two\n"],
    ["ordered_list", "1. one\n2. two\n"],
    ["task_list", "- [ ] one\n- [ ] two\n"],
  ])("a second %s takes the list off", async (command, on) => {
    const editor = await open(on);
    select_all(editor);
    expect(is_block_command_active(command, editor.view)).toBe(true);

    toggle_format(command, editor.view);

    expect(editor.markdown()).toBe(TWO);
  });

  it.each([
    ["a list", "- one\n- two\n"],
    ["a table", "| a | b |\n| - | - |\n| c | d |\n"],
    ["a callout", "> [!note] one\n> two\n"],
    ["a rule", "---\n"],
    ["math", "$$\nx\n$$\n"],
    ["frontmatter", "---\na: 1\n---\n\none\n"],
    ["nothing", ""],
  ])("code_block does not throw in a note with %s", async (_name, markdown) => {
    const editor = await open(markdown);
    select_all(editor);

    expect(() => toggle_format("code_block", editor.view)).not.toThrow();
    editor.view.state.doc.check();
  });
});

it("code_block does not throw on a selected top-level math block", async () => {
  const editor = await open("$$\nx\n$$\n\ntwo\n");
  const { state } = editor.view;
  editor.view.dispatch(
    state.tr.setSelection(NodeSelection.create(state.doc, 0)),
  );

  expect(() => toggle_format("code_block", editor.view)).not.toThrow();
  editor.view.state.doc.check();
  expect(editor.markdown()).toContain("x");
  expect(editor.markdown()).toContain("two");
});
