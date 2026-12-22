/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { TextSelection } from "prosemirror-state";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import type { EditorSession } from "$lib/features/editor/ports";
import type { ToolbarVisibility } from "$lib/shared/types/editor_settings";
import { flushSync } from "../helpers/svelte_client_runtime";
import { reactive_hotkeys } from "../helpers/reactive_hotkeys.svelte";

let session: EditorSession | null = null;
let root: HTMLElement | null = null;

async function start(
  toolbar: ToolbarVisibility,
  markdown = "one two\n",
  get_hotkey_label?: (action_id: string) => string | null,
) {
  root = document.createElement("div");
  document.body.appendChild(root);
  session = await create_prosemirror_editor_port().start_session({
    root,
    initial_markdown: markdown,
    note_path: "test.md",
    vault_id: null,
    syntax_reveal_enabled: false,
    events: {
      on_markdown_change: vi.fn(),
      on_dirty_state_change: vi.fn(),
      ...(get_hotkey_label && { get_hotkey_label }),
    },
  });
  const view = session.get_view?.();
  if (!view) throw new Error("session has no view");
  session.set_toolbar_visibility?.(toolbar);
  select(1, 4);
  return { session, view, root };
}

function select(from: number, to = from) {
  const view = session?.get_view?.();
  if (!view) throw new Error("session has no view");
  flushSync(() => {
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, from, to),
      ),
    );
  });
}

function edit_link(): boolean | undefined {
  let opened: boolean | undefined;
  flushSync(() => {
    opened = session?.edit_link?.();
  });
  return opened;
}

const link_inputs = () =>
  Array.from(document.querySelectorAll<HTMLInputElement>('input[type="url"]'));

function link_input(): HTMLInputElement {
  const [input] = link_inputs();
  if (!input) throw new Error("the link input is not open");
  return input;
}

function press(element: Element, init: KeyboardEventInit) {
  flushSync(() => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        ...init,
        bubbles: true,
        cancelable: true,
      }),
    );
  });
}

afterEach(() => {
  session?.destroy();
  session = null;
  document.body.innerHTML = "";
});

describe.each<ToolbarVisibility>(["always_hide", "always_show"])(
  "edit_link with the toolbar set to %s",
  (toolbar) => {
    it("opens one link input, focuses it and links the selection", async () => {
      await start(toolbar);
      expect(edit_link()).toBe(true);
      expect(link_inputs()).toHaveLength(1);
      await vi.waitFor(() => {
        expect(document.activeElement).toBe(link_input());
      });

      const input = link_input();
      input.value = "https://example.com";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      press(input, { key: "Enter" });

      expect(session?.get_markdown()).toBe("[one](https://example.com) two\n");
      expect(link_inputs()).toHaveLength(0);
    });

    it("shows the address of the link at the cursor and removes the link", async () => {
      await start(toolbar, "[one](https://a.test) two\n");
      select(2);
      edit_link();
      expect(link_input().value).toBe("https://a.test");
      const remove = Array.from(document.querySelectorAll("button")).find(
        (button) => button.textContent?.trim() === "Remove",
      );
      flushSync(() => {
        remove?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
      });
      expect(session?.get_markdown()).toBe("one two\n");
      expect(link_inputs()).toHaveLength(0);
    });

    it("closes on Escape and on a second call, and opens again", async () => {
      await start(toolbar);
      edit_link();
      press(link_input(), { key: "Escape" });
      expect(link_inputs()).toHaveLength(0);
      edit_link();
      expect(link_inputs()).toHaveLength(1);
      edit_link();
      expect(link_inputs()).toHaveLength(0);
    });

    it("opens nothing without a selection or a link", async () => {
      await start(toolbar);
      select(2);
      expect(edit_link()).toBe(false);
      expect(link_inputs()).toHaveLength(0);
    });

    it("opens nothing in a read-only note", async () => {
      const { session: current } = await start(toolbar);
      current.set_editable?.(false);
      expect(edit_link()).toBe(false);
      expect(link_inputs()).toHaveLength(0);
    });

    it("removes the link input with the session", async () => {
      const { session: current } = await start(toolbar);
      edit_link();
      flushSync(() => current.destroy());
      expect(link_inputs()).toHaveLength(0);
    });
  },
);

it("shows no toolbar buttons when the link input opens with a hidden toolbar", async () => {
  await start("always_hide");
  edit_link();
  expect(link_inputs()).toHaveLength(1);
  expect(document.querySelector('[role="toolbar"]')).toBeNull();
});

it("keeps one link input when the toolbar appears while it is open", async () => {
  await start("always_hide");
  edit_link();
  session?.set_toolbar_visibility?.("always_show");
  select(1, 4);
  expect(document.querySelectorAll('[role="toolbar"]')).toHaveLength(1);
  expect(link_inputs()).toHaveLength(0);
  edit_link();
  expect(link_inputs()).toHaveLength(1);
});

it("marks the visual editor in the way that the app shortcuts read", async () => {
  const { session: current, view } = await start("always_hide");
  expect(view.dom.classList.contains("ProseMirror")).toBe(true);
  expect(view.dom.getAttribute("contenteditable")).toBe("true");
  current.set_editable?.(false);
  expect(view.dom.getAttribute("contenteditable")).toBe("false");
});

describe("fixed editor keys", () => {
  it.each<[string, KeyboardEventInit]>([
    ["Mod+K", { key: "k", code: "KeyK", ctrlKey: true }],
    [
      "Mod+Shift+E",
      { key: "E", code: "KeyE", keyCode: 69, ctrlKey: true, shiftKey: true },
    ],
    [
      "Mod+Shift+D",
      { key: "D", code: "KeyD", keyCode: 68, ctrlKey: true, shiftKey: true },
    ],
  ])("%s has no second handler in the editor", async (_label, init) => {
    const { view } = await start("always_show");
    const before = view.state.doc;
    press(view.dom, init);
    expect(view.state.doc.eq(before)).toBe(true);
    expect(link_inputs()).toHaveLength(0);
  });
});

describe("toolbar key hints", () => {
  const title = (label: string) =>
    Array.from(
      document.querySelectorAll<HTMLElement>('[role="toolbar"] button'),
    )
      .map((button) => button.title)
      .find((text) => text.startsWith(label));

  it("follow the live bindings", async () => {
    const hotkeys = reactive_hotkeys();
    await start("always_show", "one two\n", hotkeys.label);
    expect(title("Link")).toBe("Link (Ctrl+K)");
    expect(title("Code Block")).toBe("Code Block");

    flushSync(() => {
      hotkeys.bind("editor.edit_link", null);
      hotkeys.bind("editor.turn_into.code_block", "CmdOrCtrl+Shift+Y");
    });
    expect(title("Link")).toBe("Link");
    expect(title("Code Block")).toBe("Code Block (Ctrl+Shift+Y)");
  });

  it("show no key when the host gives no bindings", async () => {
    await start("always_show");
    expect(title("Link")).toBe("Link");
    expect(title("Code Block")).toBe("Code Block");
    expect(title("Bold")).toBe("Bold (Ctrl+B)");
  });
});
