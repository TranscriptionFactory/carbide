// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { use_keyboard_shortcuts } from "$lib/hooks/use_keyboard_shortcuts.svelte";
import { DEFAULT_HOTKEYS } from "$lib/features/hotkey";
import type { HotkeyBinding } from "$lib/features/hotkey";
import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import type { VimNavStore } from "$lib/features/vim_nav";

const LINK = "editor.edit_link";
const PREVIOUS_TAB = "tab.prev";

let dispose: (() => void) | null = null;

function rebind(action_id: string, key: string): HotkeyBinding[] {
  return DEFAULT_HOTKEYS.map((binding) =>
    binding.action_id === action_id ? { ...binding, key } : binding,
  );
}

function setup(bindings: HotkeyBinding[] = DEFAULT_HOTKEYS) {
  const execute = vi.fn();
  const shortcuts = use_keyboard_shortcuts({
    hotkeys_config: () => ({ bindings }),
    is_enabled: () => true,
    is_blocked: () => false,
    is_omnibar_open: () => false,
    is_hotkey_recorder_open: () => false,
    is_vault_switcher_open: () => false,
    is_terminal_focused: () => false,
    has_tabs: () => true,
    can_undo_delete: () => false,
    vim_nav_enabled: () => false,
    vim_nav_store: () => ({}) as VimNavStore,
    action_registry: { execute } as unknown as ActionRegistry,
    on_close_vault_switcher: vi.fn(),
    on_select_pinned_vault: vi.fn(),
    on_switch_to_tab: vi.fn(),
    on_undo_delete: vi.fn(),
  });
  window.addEventListener("keydown", shortcuts.handle_keydown_capture, true);
  window.addEventListener("keydown", shortcuts.handle_keydown);
  dispose = () => {
    window.removeEventListener(
      "keydown",
      shortcuts.handle_keydown_capture,
      true,
    );
    window.removeEventListener("keydown", shortcuts.handle_keydown);
  };

  function press(html: string, init: KeyboardEventInit) {
    document.body.innerHTML = html;
    const target = document.querySelector("[data-focus]");
    if (!target) throw new Error("no element has the focus");
    const reached = vi.fn();
    target.addEventListener("keydown", reached);
    const event = new KeyboardEvent("keydown", {
      ...init,
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return { event, reached: reached.mock.calls.length === 1 };
  }

  return { execute, press };
}

const VISUAL =
  '<div class="ProseMirror" contenteditable="true" data-focus></div>';
const OUTSIDE: [string, string][] = [
  ["the page", "<div data-focus></div>"],
  [
    "the source editor",
    '<div class="cm-content" contenteditable="true" data-focus></div>',
  ],
  [
    "a field inside the visual editor",
    '<div class="ProseMirror" contenteditable="true"><input data-focus /></div>',
  ],
  [
    "a read-only visual editor",
    '<div class="ProseMirror" contenteditable="false" data-focus></div>',
  ],
];

const K = { key: "k", code: "KeyK" };
const SHIFT_K = { key: "K", code: "KeyK", shiftKey: true };

afterEach(() => {
  dispose?.();
  dispose = null;
  document.body.innerHTML = "";
});

describe("Mod+K", () => {
  it.each([
    ["Ctrl", { ctrlKey: true }],
    ["Cmd", { metaKey: true }],
  ])("%s+K runs Link in the visual editor", (_label, modifier) => {
    const { execute, press } = setup();
    const { event } = press(VISUAL, { ...K, ...modifier });
    expect(execute.mock.calls).toEqual([[LINK]]);
    expect(event.defaultPrevented).toBe(true);
  });

  it.each(OUTSIDE)("does nothing in %s and lets the key pass", (_l, html) => {
    const { execute, press } = setup();
    for (const modifier of [{ ctrlKey: true }, { metaKey: true }]) {
      const { event, reached } = press(html, { ...K, ...modifier });
      expect(execute).not.toHaveBeenCalled();
      expect(event.defaultPrevented).toBe(false);
      expect(reached).toBe(true);
    }
  });

  it.each<[string, KeyboardEventInit]>([
    ["K", K],
    ["Shift+K", SHIFT_K],
    ["Alt+K", { key: "˚", code: "KeyK", altKey: true }],
  ])("%s without Ctrl or Cmd runs nothing", (_label, init) => {
    const { execute, press } = setup();
    press(VISUAL, init);
    expect(execute).not.toHaveBeenCalled();
  });

  it.each([{ ctrlKey: true }, { metaKey: true }])(
    "does not take another letter with %j",
    (modifier) => {
      const { execute, press } = setup();
      for (const letter of ["b", "i", "e", "u", "y"]) {
        press(VISUAL, {
          key: letter,
          code: `Key${letter.toUpperCase()}`,
          ...modifier,
        });
      }
      expect(execute).not.toHaveBeenCalled();
    },
  );
});

describe("Previous Tab", () => {
  it.each<[string, KeyboardEventInit]>([
    ["Ctrl+Alt+K", { ...K, ctrlKey: true, altKey: true }],
    [
      "Cmd+Option+K (macOS composes the letter)",
      { key: "˚", code: "KeyK", metaKey: true, altKey: true },
    ],
  ])("%s runs it in the editor and outside", (_label, init) => {
    const { execute, press } = setup();
    press(VISUAL, init);
    press("<div data-focus></div>", init);
    expect(execute.mock.calls).toEqual([[PREVIOUS_TAB], [PREVIOUS_TAB]]);
  });
});

describe("a bound block command", () => {
  it.each(["editor.turn_into.code_block", "editor.duplicate_block"])(
    "%s runs in the visual editor only",
    (action_id) => {
      const { execute, press } = setup(rebind(action_id, "CmdOrCtrl+Shift+Y"));
      const init = {
        key: "Y",
        code: "KeyY",
        ctrlKey: true,
        shiftKey: true,
      };
      press("<div data-focus></div>", init);
      expect(execute).not.toHaveBeenCalled();
      press(VISUAL, init);
      expect(execute.mock.calls).toEqual([[action_id]]);
    },
  );
});
