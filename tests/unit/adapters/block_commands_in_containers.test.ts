/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import { toggle_format } from "$lib/features/editor/adapters/formatting_toolbar_commands";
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

const CONTAINERS = [
  {
    name: "a table cell",
    head: "| aa | bb |\n| --- | --- |\n| spot | dd |\n",
    emptied: "| aa | bb |\n| --- | --- |\n|  | dd |\n",
  },
  {
    name: "a table header",
    head: "| spot | bb |\n| --- | --- |\n| cc | dd |\n",
    emptied: "|  | bb |\n| --- | --- |\n| cc | dd |\n",
  },
  {
    name: "a callout title",
    head: "> [!note] spot\n> body\n",
    emptied: "> [!note]\n> body\n",
  },
  {
    name: "a details summary",
    head: "<details open>\n<summary>spot</summary>\n\nbody\n\n</details>\n",
    emptied: "<details open>\n<summary></summary>\n\nbody\n\n</details>\n",
  },
  {
    name: "a table in a callout body",
    head: "> [!note] title\n> | aa | bb |\n> | --- | --- |\n> | spot | dd |\n",
    emptied: "> [!note] title\n> | aa | bb |\n> | --- | --- |\n> |  | dd |\n",
    quoted: true,
  },
];

const BLOCKS = [
  { command: "h1", type: "heading" },
  { command: "h3", type: "heading" },
  { command: "bullet", type: "bullet_list" },
  { command: "ordered", type: "ordered_list" },
  { command: "todo", type: "bullet_list" },
  { command: "blockquote", type: "blockquote" },
  { command: "callout-note", type: "callout" },
  { command: "collapsible", type: "details_block" },
  { command: "code", type: "code_block" },
  { command: "table", type: "table" },
  { command: "divider", type: "hr" },
  { command: "math", type: "math_block" },
  { command: "backlinks", type: "code_block" },
];

function container_and_next(editor: TypedEditorSession, quoted?: boolean) {
  const { doc } = editor.view.state;
  const parent = quoted ? doc.firstChild?.lastChild : doc;
  return [parent?.maybeChild(0), parent?.maybeChild(1)];
}

function undo_all(editor: TypedEditorSession) {
  for (let step = 0; step < 20; step++) editor.press("z", { ctrlKey: true });
}

describe.each(CONTAINERS)("a block command in $name", (container) => {
  const markdown = `${container.head}\nend\n`;

  it.each(BLOCKS)(
    "/$command goes after the container and keeps the text",
    async ({ command, type }) => {
      const editor = await open(markdown);
      const before = container_and_next(editor, container.quoted)[0];
      editor.cursor_before("spot");

      editor.type(`/${command}`);
      editor.press("Enter");

      const [first, second] = container_and_next(editor, container.quoted);
      expect(first?.toString()).toBe(before?.toString());
      expect(second?.type.name).toBe(type);
      expect(editor.view.state.selection.from).toBeGreaterThan(
        editor.view.state.doc.resolve(0).posAtIndex(0) + (first?.nodeSize ?? 0),
      );
      expect(() => {
        editor.view.state.doc.check();
      }).not.toThrow();

      undo_all(editor);
      expect(editor.markdown()).toBe(markdown);
    },
  );

  it("--- goes after the container", async () => {
    const editor = await open(markdown);
    editor.select_text("spot");
    editor.view.dispatch(editor.view.state.tr.deleteSelection());
    const before = container_and_next(editor, container.quoted)[0];

    editor.type("---");

    const [first, second] = container_and_next(editor, container.quoted);
    expect(first?.toString()).toBe(before?.toString());
    expect(second?.type.name).toBe("hr");
    expect(editor.view.state.selection.$from.parent.type.name).toBe(
      "paragraph",
    );

    editor.type("next");
    const saved = editor.markdown();
    expect(serialize_markdown(parse_markdown(saved))).toBe(saved);
    expect(saved).toContain("---\n");
    expect(saved).toContain("next");
  });

  it("the fence picker puts the code block after the container", async () => {
    const editor = await open(markdown);
    const before = container_and_next(editor, container.quoted)[0];
    editor.cursor_before("spot");

    editor.type("```js");
    editor.press("Enter");

    const [first, second] = container_and_next(editor, container.quoted);
    expect(first?.toString()).toBe(before?.toString());
    expect(second?.type.name).toBe("code_block");
    expect(second?.attrs["language"]).toBe("javascript");
    expect(editor.view.state.selection.$from.parent).toBe(second);
  });

  it("a typed task marker stays text", async () => {
    const editor = await open(markdown);
    editor.cursor_before("spot");

    editor.type("- [ ] ");

    const [first, second] = container_and_next(editor, container.quoted);
    expect(first?.textContent).toContain("- [ ] spot");
    expect(second?.type.name).not.toBe("bullet_list");
  });

  it.each([
    { button: "table" as const, type: "table" },
    { button: "horizontal_rule" as const, type: "hr" },
  ])(
    "the toolbar button $button puts the block after it",
    async ({ button, type }) => {
      const editor = await open(markdown);
      const before = container_and_next(editor, container.quoted)[0];
      editor.cursor_after("sp");

      expect(toggle_format(button, editor.view)).toBe(true);

      const [first, second] = container_and_next(editor, container.quoted);
      expect(first?.toString()).toBe(before?.toString());
      expect(second?.type.name).toBe(type);
    },
  );
});

it("a block command in the body of a callout stays in the body", async () => {
  const editor = await open("> [!note] title\n> body\n");
  editor.cursor_before("body");

  editor.type("/divider");
  editor.press("Enter");

  expect(editor.markdown()).toBe("> [!note] title\n>\n> ---\n>\n> body\n");
});

it("--- in a list item stays in the item", async () => {
  const editor = await open("- x\n");
  editor.cursor_after("x");
  editor.press("Enter");

  editor.type("---");

  const list = editor.view.state.doc.firstChild;
  expect(list?.type.name).toBe("bullet_list");
  expect(list?.lastChild?.child(1).type.name).toBe("hr");
});
