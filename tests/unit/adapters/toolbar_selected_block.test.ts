/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { NodeSelection } from "prosemirror-state";
import {
  is_block_command_active,
  is_command_available,
  toggle_format,
  type FormattingCommand,
} from "$lib/features/editor/adapters/formatting_toolbar_commands";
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

async function open_with_block_selected(markdown: string, index: number) {
  session = await start_typed_session(markdown);
  select_block(session, index);
  return session;
}

function select_block({ view }: TypedEditorSession, index: number) {
  const { state } = view;
  let pos = 0;
  for (let i = 0; i < index; i++) pos += state.doc.child(i).nodeSize;
  view.dispatch(state.tr.setSelection(NodeSelection.create(state.doc, pos)));
}

const LISTS: FormattingCommand[] = ["bullet_list", "ordered_list", "task_list"];
const BLOCKS = [
  ["divider", "---"],
  ["file embed", "![[doc.pdf]]"],
  ["note embed", "![[Other note]]"],
] as const;

describe.each(BLOCKS)("a list button with a selected %s", (_name, block) => {
  it.each(LISTS)("%s does not change the paragraph above", async (command) => {
    const note = `above\n\n${block}\n\nbelow\n`;
    const editor = await open_with_block_selected(note, 1);
    expect(editor.view.state.selection).toBeInstanceOf(NodeSelection);
    expect(editor.view.state.doc.child(1).type.name).not.toBe("paragraph");

    toggle_format(command, editor.view);

    expect(editor.view.state.doc.child(0).type.name).toBe("paragraph");
    expect(editor.view.state.doc.child(0).textContent).toBe("above");
  });

  it("is not active and keeps the list above", async () => {
    const note = `- one\n- two\n\n${block}\n\nbelow\n`;
    const editor = await open_with_block_selected(note, 1);

    expect(is_block_command_active("bullet_list", editor.view)).toBe(false);
    toggle_format("bullet_list", editor.view);

    expect(editor.markdown()).toContain("- one\n- two\n");
  });
});

it.each(LISTS)(
  "%s does not change the text above an image",
  async (command) => {
    session = await start_typed_session("above\n\nbelow\n");
    const { view } = session;
    const image = schema.nodes["image-block"].create({ src: "pic.png" });
    view.dispatch(
      view.state.tr.insert(view.state.doc.child(0).nodeSize, image),
    );
    select_block(session, 1);

    toggle_format(command, view);

    expect(view.state.doc.child(0).type.name).toBe("paragraph");
  },
);

it("a list button is not available on a selected divider", async () => {
  const editor = await open_with_block_selected("above\n\n---\n\nbelow\n", 1);

  for (const command of LISTS) {
    expect(is_command_available(command, editor.view)).toBe(false);
  }
});

it("a list button still changes a selected paragraph or list", async () => {
  const paragraph = await open_with_block_selected("above\n\nmid\n", 1);
  toggle_format("bullet_list", paragraph.view);
  expect(paragraph.markdown()).toBe("above\n\n- mid\n");
  paragraph.destroy();

  const list = await open_with_block_selected("above\n\n- mid\n", 1);
  expect(is_block_command_active("bullet_list", list.view)).toBe(true);
  toggle_format("ordered_list", list.view);
  expect(list.markdown()).toBe("above\n\n1. mid\n");
});
