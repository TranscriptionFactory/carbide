/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import {
  is_block_command_active,
  is_command_available,
  toggle_format,
  type FormattingCommand,
} from "$lib/features/editor/adapters/formatting_toolbar_commands";
import { TextSelection } from "prosemirror-state";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function open_selected(markdown: string, first: string, last: string) {
  session = await start_typed_session(markdown);
  session.cursor_before(first);
  const from = session.view.state.selection.from;
  session.cursor_after(last);
  const { state } = session.view;
  session.view.dispatch(
    state.tr.setSelection(
      TextSelection.create(state.doc, from, state.selection.to),
    ),
  );
  return session;
}

describe("a selection that starts in a list and ends below it", () => {
  it.each<[FormattingCommand, string]>([
    ["bullet_list", "- one\n- two\n- three\n"],
    ["ordered_list", "1. one\n2. two\n3. three\n"],
    ["task_list", "- [ ] one\n- [ ] two\n- [ ] three\n"],
  ])("%s makes one list", async (command, after) => {
    const editor = await open_selected(
      "- one\n- two\n\nthree\n",
      "one",
      "three",
    );
    expect(is_block_command_active(command, editor.view)).toBe(false);
    expect(is_command_available(command, editor.view)).toBe(true);

    expect(toggle_format(command, editor.view)).toBe(true);

    editor.view.state.doc.check();
    expect(editor.markdown()).toBe(after);
    expect(is_block_command_active(command, editor.view)).toBe(true);

    editor.press("z", { ctrlKey: true });
    expect(editor.markdown()).toBe("- one\n- two\n\nthree\n");
  });

  it("joins a paragraph above, a list of another kind and marks", async () => {
    const editor = await open_selected(
      "a **b**\n\n1. one\n   - deep\n2. two\n\nend\n",
      "a ",
      "end",
    );

    toggle_format("bullet_list", editor.view);

    editor.view.state.doc.check();
    expect(editor.markdown()).toBe(
      "- a **b**\n- one\n  - deep\n- two\n- end\n",
    );
  });

  it("makes tasks only of the selected items", async () => {
    const editor = await open_selected(
      "- one\n- [x] two\n\nthree\n",
      "two",
      "three",
    );

    toggle_format("task_list", editor.view);

    expect(editor.markdown()).toBe("- one\n- [x] two\n- [ ] three\n");
  });

  it("is not available with a heading in the selection", async () => {
    const editor = await open_selected("- one\n\n# two\n", "one", "two");

    expect(is_command_available("bullet_list", editor.view)).toBe(false);
  });
});

describe("a selection from a nested list to an item of the outer list", () => {
  const NESTED = "1. one\n   - two\n2. three\n";

  it("shows the kind of the list that holds the full selection", async () => {
    const editor = await open_selected(NESTED, "two", "three");

    expect(is_block_command_active("ordered_list", editor.view)).toBe(true);
    expect(is_block_command_active("bullet_list", editor.view)).toBe(false);
  });

  it("changes the outer list", async () => {
    const editor = await open_selected(NESTED, "two", "three");

    toggle_format("bullet_list", editor.view);

    expect(editor.markdown()).toBe("- one\n  - two\n- three\n");
  });
});
