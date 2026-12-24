/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
vi.mock(
  "$lib/components/ui/context-menu",
  async () => import("../../../helpers/ui_stubs/context_menu_full"),
);

const toast_info = vi.hoisted(() => vi.fn());
vi.mock("svelte-sonner", () => ({ toast: { info: toast_info } }));

import type { RichClipboardPayload } from "$lib/features/clipboard";
import { block_selection_plugin_key } from "$lib/features/editor/adapters/block_selection_plugin";
import {
  render_editor_context_menu,
  type EditorContextMenuState,
} from "../../../helpers/editor_context_menu_harness";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../../../helpers/typed_editor_session";

const NOTE = "one two three\n\nfour **five** six\n";

let editor: TypedEditorSession;
let menu: ReturnType<typeof render_editor_context_menu>;
let written: RichClipboardPayload[];

function open_menu(
  initial: Partial<EditorContextMenuState> = {},
  write_rich = (payload: RichClipboardPayload) => {
    written.push(payload);
    return Promise.resolve();
  },
) {
  menu = render_editor_context_menu(initial, {
    session: editor.session,
    write_rich,
  });
}

function right_click_at(pos: number) {
  editor.view.posAtCoords = () => ({ pos, inside: -1 });
  menu.right_click();
}

function open_menu_with_clipboard(
  read_rich: () => Promise<RichClipboardPayload>,
  initial: Partial<EditorContextMenuState> = {},
) {
  menu = render_editor_context_menu(initial, {
    session: editor.session,
    read_rich,
  });
}

const copied =
  (text: string, html = "") =>
  () =>
    Promise.resolve({ html, text });

beforeEach(async () => {
  toast_info.mockReset();
  written = [];
  editor = await start_typed_session(NOTE);
});

afterEach(() => {
  menu.cleanup();
  editor.destroy();
  document.body.innerHTML = "";
});

describe("right-click in a text selection", () => {
  it("Copy copies the selected words only", async () => {
    editor.select_text("two");
    open_menu();
    right_click_at(editor.view.state.selection.from + 1);
    menu.click_item("Copy");

    await vi.waitFor(() => {
      expect(written).toHaveLength(1);
    });
    expect(written[0]?.text.trim()).toBe("two");
    expect(written[0]?.html).toContain("two");
    expect(written[0]?.html).not.toContain("three");
    expect(editor.markdown()).toBe(NOTE);
  });

  it("Copy gives the same content as the copy key", async () => {
    editor.select_text("five");
    open_menu();
    const { dom, text } = editor.view.serializeForClipboard(
      editor.view.state.selection.content(),
    );
    right_click_at(editor.view.state.selection.from);
    menu.click_item("Copy");

    await vi.waitFor(() => {
      expect(written).toEqual([{ html: dom.innerHTML, text }]);
    });
  });

  it("Cut copies the selected words and removes them", async () => {
    editor.select_text("two ");
    open_menu();
    right_click_at(editor.view.state.selection.from + 1);
    menu.click_item("Cut");

    await vi.waitFor(() => {
      expect(editor.markdown()).toBe("one three\n\nfour **five** six\n");
    });
    expect(written[0]?.text.trim()).toBe("two");
  });

  it("Cut keeps the text when the clipboard write fails", async () => {
    editor.select_text("two ");
    open_menu({}, () => Promise.reject(new Error("clipboard: write denied")));
    right_click_at(editor.view.state.selection.from + 1);
    menu.click_item("Cut");
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(menu.clipboard.copy_rich).toHaveBeenCalledTimes(1);
    expect(editor.markdown()).toBe(NOTE);
  });

  it("does not show Cut in read-only mode", async () => {
    editor.select_text("two");
    open_menu({ editor_mode: "read_only" });
    right_click_at(editor.view.state.selection.from + 1);

    expect(menu.has_item("Cut")).toBe(false);
    menu.click_item("Copy");
    await vi.waitFor(() => {
      expect(written[0]?.text.trim()).toBe("two");
    });
  });
});

describe("right-click with no selection under the pointer", () => {
  it("Copy copies the block when the click is outside the selection", async () => {
    editor.select_text("two");
    open_menu();
    right_click_at(editor.view.state.doc.child(0).nodeSize + 2);
    menu.click_item("Copy");

    await vi.waitFor(() => {
      expect(written[0]?.text.trim()).toBe("four **five** six");
    });
    expect(menu.has_item("Cut")).toBe(false);
  });

  it("Copy copies the block when nothing is selected", async () => {
    editor.cursor_before("two");
    open_menu();
    right_click_at(editor.view.state.selection.from);
    menu.click_item("Copy");

    await vi.waitFor(() => {
      expect(written[0]?.text.trim()).toBe("one two three");
    });
    expect(menu.has_item("Cut")).toBe(false);
  });

  it("Copy copies the selected blocks when two blocks are selected", async () => {
    editor.select_text("two");
    const second = editor.view.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.view.state.tr.setMeta(block_selection_plugin_key, {
        action: "set",
        positions: [0, second],
      }),
    );
    open_menu();
    right_click_at(editor.view.state.selection.from + 1);
    menu.click_item("Copy");

    await vi.waitFor(() => {
      expect(written[0]?.text.trim()).toBe(NOTE.trim());
    });
    expect(menu.has_item("Cut")).toBe(false);
  });
});

describe("Paste in the menu", () => {
  it.each([
    ["plain text", copied("new"), "one new three"],
    ["Markdown", copied("**new**"), "one **new** three"],
    ["rich text", copied("new", "<p><em>new</em></p>"), "one *new* three"],
    [
      "a link address",
      copied("https://d.example/"),
      "one [two](https://d.example/) three",
    ],
  ])("puts %s in the selection", async (_name, read_rich, expected) => {
    editor.select_text("two");
    open_menu_with_clipboard(read_rich);
    right_click_at(editor.view.state.selection.from + 1);
    menu.click_item("Paste");

    await vi.waitFor(() => {
      expect(editor.markdown()).toBe(`${expected}\n\nfour **five** six\n`);
    });
  });

  it("pastes at the pointer when the click is outside the selection", async () => {
    editor.select_text("two");
    open_menu_with_clipboard(copied("new"));
    right_click_at(editor.view.state.doc.child(0).nodeSize + 1);
    menu.click_item("Paste");

    await vi.waitFor(() => {
      expect(editor.markdown()).toBe("one two three\n\nnewfour **five** six\n");
    });
  });

  it.each([
    ["is refused", () => Promise.reject(new Error("clipboard: read denied"))],
    ["holds no text", copied("")],
  ])("says so when the clipboard %s", async (_name, read_rich) => {
    editor.select_text("two");
    open_menu_with_clipboard(read_rich);
    right_click_at(editor.view.state.selection.from + 1);
    menu.click_item("Paste");

    await vi.waitFor(() => {
      expect(toast_info).toHaveBeenCalledTimes(1);
    });
    expect(editor.markdown()).toBe(NOTE);
  });

  it("is not shown in read-only mode or for selected blocks", () => {
    open_menu_with_clipboard(copied("new"), { editor_mode: "read_only" });
    right_click_at(1);
    expect(menu.has_item("Paste")).toBe(false);
    menu.cleanup();

    const second = editor.view.state.doc.child(0).nodeSize;
    editor.view.dispatch(
      editor.view.state.tr.setMeta(block_selection_plugin_key, {
        action: "set",
        positions: [0, second],
      }),
    );
    open_menu_with_clipboard(copied("new"));
    right_click_at(1);
    expect(menu.has_item("Paste")).toBe(false);
  });
});

describe("Link in the menu", () => {
  it("opens the link input for the selected words", () => {
    editor.select_text("two");
    open_menu();
    right_click_at(editor.view.state.selection.from + 1);
    menu.click_item("Link");

    expect(document.querySelector(".LinkPopover__input")).not.toBeNull();
    expect(toast_info).not.toHaveBeenCalled();
  });

  it("is shown only for selected text that can change", () => {
    editor.cursor_before("two");
    open_menu();
    right_click_at(editor.view.state.selection.from);
    expect(menu.has_item("Link")).toBe(false);
    menu.cleanup();

    editor.select_text("two");
    open_menu({ editor_mode: "read_only" });
    right_click_at(editor.view.state.selection.from + 1);
    expect(menu.has_item("Link")).toBe(false);
  });
});
