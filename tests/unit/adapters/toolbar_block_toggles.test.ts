/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { TextSelection } from "prosemirror-state";
import { flushSync, mount, unmount } from "svelte";
import FormattingToolbar from "$lib/features/editor/ui/formatting_toolbar.svelte";
import {
  is_block_command_active,
  is_command_available,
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

async function open(markdown: string, cursor: string) {
  session = await start_typed_session(markdown);
  session.cursor_after(cursor);
  return session;
}

function click(editor: TypedEditorSession, command: FormattingCommand) {
  expect(is_command_available(command, editor.view)).toBe(true);
  expect(toggle_format(command, editor.view)).toBe(true);
  editor.view.state.doc.check();
}

const LINE = "buy **milk** at [shop](https://shop.example)";

describe("a second click on a block button", () => {
  it.each<[FormattingCommand, string]>([
    ["heading1", `# ${LINE}\n`],
    ["heading2", `## ${LINE}\n`],
    ["heading3", `### ${LINE}\n`],
    ["blockquote", `> ${LINE}\n`],
    ["bullet_list", `- ${LINE}\n`],
    ["ordered_list", `1. ${LINE}\n`],
    ["task_list", `- [ ] ${LINE}\n`],
  ])("%s gives the paragraph back", async (command, on) => {
    const editor = await open(`${LINE}\n`, "buy");

    click(editor, command);
    expect(editor.markdown()).toBe(on);
    expect(is_block_command_active(command, editor.view)).toBe(true);

    click(editor, command);
    expect(editor.markdown()).toBe(`${LINE}\n`);
    expect(is_block_command_active(command, editor.view)).toBe(false);
  });

  it("code_block gives the text back", async () => {
    const editor = await open("plain words\n", "plain");

    click(editor, "code_block");
    expect(editor.markdown()).toBe("```\nplain words\n```\n");

    click(editor, "code_block");
    expect(editor.markdown()).toBe("plain words\n");
  });

  it("code_block keeps each line and each empty line as a break", async () => {
    const editor = await open("```js\none\ntwo\n\nthree\n```\n", "one");

    click(editor, "code_block");

    expect(editor.markdown()).toBe("one\ntwo\n\nthree\n");
  });
});

describe("a block button in a container", () => {
  it("quote off keeps the list in the quote", async () => {
    const editor = await open("> - one\n> - two\n", "one");

    click(editor, "blockquote");

    expect(editor.markdown()).toBe("- one\n- two\n");
  });

  it("quote does not nest a second quote", async () => {
    const editor = await open("> one\n", "one");

    click(editor, "blockquote");

    expect(editor.markdown()).toBe("one\n");
  });

  it("heading off keeps the quote around it", async () => {
    const editor = await open("> ## one\n>\n> two\n", "one");

    click(editor, "heading2");

    expect(editor.markdown()).toBe("> one\n>\n> two\n");
  });

  it("list off changes only the item with the cursor", async () => {
    const editor = await open("- one\n- two\n- three\n", "two");

    click(editor, "bullet_list");

    expect(editor.markdown()).toBe("- one\n\ntwo\n\n- three\n");
  });

  it("task list on in a quote makes the task in the quote", async () => {
    const editor = await open("> one\n", "one");

    click(editor, "task_list");

    expect(editor.markdown()).toBe("> - [ ] one\n");
  });
});

describe("a list button in a list of a different kind", () => {
  it.each<[string, FormattingCommand, string, string]>([
    [
      "bullet to numbered",
      "ordered_list",
      "- one\n- two\n",
      "1. one\n2. two\n",
    ],
    ["numbered to bullet", "bullet_list", "1. one\n2. two\n", "- one\n- two\n"],
    ["bullet to task", "task_list", "- one\n- two\n", "- [ ] one\n- two\n"],
    ["task to bullet", "bullet_list", "- [x] one\n- two\n", "- one\n- two\n"],
  ])("%s", async (_name, command, before, after) => {
    const editor = await open(before, "one");

    click(editor, command);

    expect(editor.markdown()).toBe(after);
    expect(is_block_command_active(command, editor.view)).toBe(true);
  });

  it("changes only the nearest list", async () => {
    const editor = await open("- one\n  - two\n", "two");

    click(editor, "ordered_list");

    expect(editor.markdown()).toBe("- one\n  1. two\n");
    expect(is_block_command_active("bullet_list", editor.view)).toBe(false);
  });

  it("task list sets each selected item", async () => {
    const editor = await open("- one\n- two\n- three\n", "one");
    const from = editor.view.state.selection.from;
    editor.cursor_after("two");
    const { state } = editor.view;
    editor.view.dispatch(
      state.tr.setSelection(
        TextSelection.create(state.doc, from, state.selection.to),
      ),
    );

    click(editor, "task_list");

    expect(editor.markdown()).toBe("- [ ] one\n- [ ] two\n- three\n");
  });
});

describe("Horizontal Rule", () => {
  it("replaces an empty line", async () => {
    const editor = await open("one\n", "one");
    editor.press("Enter");

    click(editor, "horizontal_rule");

    expect(editor.markdown()).toBe("one\n\n---\n");
  });

  it("splits the text at the cursor and keeps it", async () => {
    const editor = await open("onetwo\n", "one");

    click(editor, "horizontal_rule");

    expect(editor.markdown()).toBe("one\n\n---\n\ntwo\n");
  });

  it("can be undone", async () => {
    const editor = await open("onetwo\n", "one");

    click(editor, "horizontal_rule");
    editor.press("z", { ctrlKey: true });

    expect(editor.markdown()).toBe("onetwo\n");
  });
});

it("Turn Into > Todo List makes a task of a paragraph", async () => {
  const editor = await open(`${LINE}\n`, "buy");

  editor.session.turn_into?.("todo_list");

  expect(editor.markdown()).toBe(`- [ ] ${LINE}\n`);
});

it("the inserted table is a valid document", async () => {
  const editor = await open("one\n", "one");

  click(editor, "table");
});

it("the toolbar has a Task List button that works", async () => {
  const editor = await open("one\n", "one");
  const target = document.createElement("div");
  const toolbar = mount(FormattingToolbar, {
    target,
    props: {
      get_view: () => editor.view,
      get_state_version: () => 0,
      get_hotkey_label: () => null,
      on_command: (command) => toggle_format(command, editor.view),
    },
  });
  flushSync();

  target
    .querySelector('button[aria-label="Task List"]')
    ?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));

  expect(editor.markdown()).toBe("- [ ] one\n");
  await unmount(toolbar);
});
