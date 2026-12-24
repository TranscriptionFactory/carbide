/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TextSelection } from "prosemirror-state";
import type { ToolbarVisibility } from "$lib/shared/types/editor_settings";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

const FILES = {
  "a.md": "plain **bold** text\n\n## Title\n",
  "b.md": "other\n",
};

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
});

function set_visibility(open: NoteWorkspace, mode: ToolbarVisibility) {
  open.stores.ui.set_editor_settings({
    ...open.stores.ui.editor_settings,
    editor_toolbar_visibility: mode,
  });
}

async function open_workspace(mode: ToolbarVisibility) {
  workspace = await open_note_workspace(FILES);
  set_visibility(workspace, mode);
  await workspace.settle();
  await workspace.open("a.md");
  return workspace;
}

function toolbars() {
  return document.querySelectorAll(".FormattingToolbar").length;
}

function button(label: string) {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>(
      ".FormattingToolbar__button",
    ),
  ].find((el) => el.title === label || el.title.startsWith(`${label} (`));
  if (!found) throw new Error(`no toolbar button "${label}"`);
  return found;
}

function is_pressed(label: string) {
  return button(label).getAttribute("aria-pressed") === "true";
}

function editor_view({ app }: NoteWorkspace) {
  const view = app.services.editor.get_editor_view();
  if (!view) throw new Error("no editor view");
  return view;
}

async function select_text(open: NoteWorkspace, text: string, length = 0) {
  const view = editor_view(open);
  let from = -1;
  view.state.doc.descendants((node, pos) => {
    const index = node.isText ? (node.text ?? "").indexOf(text) : -1;
    if (index >= 0) from = pos + index + 1;
  });
  if (from < 0) throw new Error(`"${text}" is not in the note`);
  const selection = TextSelection.create(view.state.doc, from, from + length);
  view.dispatch(view.state.tr.setSelection(selection));
  await open.settle();
}

describe("visibility of the formatting toolbar", () => {
  it("shows with the note when the setting is Always Show", async () => {
    await open_workspace("always_show");
    expect(toolbars()).toBe(1);
  });

  it("does not show when the setting is Always Hide", async () => {
    const open = await open_workspace("always_hide");
    await select_text(open, "plain");
    expect(toolbars()).toBe(0);
  });

  it("follows a change of the setting with no edit", async () => {
    const open = await open_workspace("always_show");

    set_visibility(open, "always_hide");
    await open.settle();
    expect(toolbars()).toBe(0);

    set_visibility(open, "always_show");
    await open.settle();
    expect(toolbars()).toBe(1);
  });

  it("stays when a different note opens", async () => {
    const open = await open_workspace("always_show");
    await open.open("b.md");
    expect(toolbars()).toBe(1);
  });

  it("stays when a setting starts a new editor session", async () => {
    const open = await open_workspace("always_show");
    open.stores.ui.set_editor_settings({
      ...open.stores.ui.editor_settings,
      editor_syntax_reveal:
        !open.stores.ui.editor_settings.editor_syntax_reveal,
    });
    await open.settle();
    await vi.waitFor(() => {
      expect(toolbars()).toBe(1);
    });
  });
});

describe("button states of the formatting toolbar", () => {
  it("turns Undo and Redo on and off with the history", async () => {
    const open = await open_workspace("always_show");
    expect(button("Undo").disabled).toBe(true);

    open.type_in_visual_pane("typed ");
    await open.settle();
    expect(button("Undo").disabled).toBe(false);
    expect(button("Redo").disabled).toBe(true);

    button("Undo").dispatchEvent(
      new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
    );
    await open.settle();
    expect(button("Undo").disabled).toBe(true);
    expect(button("Redo").disabled).toBe(false);
  });

  it("turns Link on with a selection and off with a cursor", async () => {
    const open = await open_workspace("always_show");
    await select_text(open, "plain", 3);
    expect(button("Link").disabled).toBe(false);

    await select_text(open, "plain");
    expect(button("Link").disabled).toBe(true);
  });

  it("shows the mark and the block at the cursor as pressed", async () => {
    const open = await open_workspace("always_show");
    await select_text(open, "bold");
    expect([is_pressed("Bold"), is_pressed("Heading 2")]).toEqual([
      true,
      false,
    ]);

    await select_text(open, "Title");
    expect([is_pressed("Bold"), is_pressed("Heading 2")]).toEqual([
      false,
      true,
    ]);
  });
});
