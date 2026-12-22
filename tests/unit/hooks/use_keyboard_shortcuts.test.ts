// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { use_keyboard_shortcuts } from "$lib/hooks/use_keyboard_shortcuts.svelte";
import { DEFAULT_HOTKEYS } from "$lib/features/hotkey";
import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import type { HotkeyConfig } from "$lib/features/hotkey";
import type { VimNavStore } from "$lib/features/vim_nav";

function create_mock_registry() {
  const execute_fn = vi.fn();
  return {
    registry: { execute: execute_fn } as unknown as ActionRegistry,
    execute: execute_fn,
  };
}

function create_mock_vim_nav_store(): VimNavStore {
  return {
    active_context: "none",
    pending_keys: "",
    cheatsheet_open: false,
    set_context: vi.fn(),
    set_pending_keys: vi.fn(),
    clear_pending: vi.fn(),
    toggle_cheatsheet: vi.fn(),
    reset: vi.fn(),
  } as unknown as VimNavStore;
}

const default_config: HotkeyConfig = {
  bindings: DEFAULT_HOTKEYS,
};

describe("use_keyboard_shortcuts", () => {
  it("executes action on registered hotkey", () => {
    const { registry, execute } = create_mock_registry();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "o",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(execute).toHaveBeenCalled();
  });

  it("does not execute when disabled", () => {
    const { registry, execute } = create_mock_registry();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => false,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "p",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(execute).not.toHaveBeenCalled();
  });

  it("does not execute when blocked", () => {
    const { registry, execute } = create_mock_registry();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => true,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "p",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(execute).not.toHaveBeenCalled();
  });

  it("closes vault switcher on mod+w when open", () => {
    const { registry, execute } = create_mock_registry();
    const on_close_vault_switcher = vi.fn();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => true,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher,
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "w",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(on_close_vault_switcher).toHaveBeenCalledTimes(1);
    expect(execute).not.toHaveBeenCalled();
  });

  it("switches to tab on number slot when tabs exist", () => {
    const { registry } = create_mock_registry();
    const on_switch_to_tab = vi.fn();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => true,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab,
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "1",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(on_switch_to_tab).toHaveBeenCalledWith(0);
  });

  it("selects pinned vault on number slot when no tabs", () => {
    const { registry } = create_mock_registry();
    const on_select_pinned_vault = vi.fn();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault,
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "1",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(on_select_pinned_vault).toHaveBeenCalledWith(0);
  });

  it("handles bubble phase hotkeys", () => {
    const { registry, execute } = create_mock_registry();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown({
      metaKey: true,
      ctrlKey: false,
      key: "s",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(execute).toHaveBeenCalled();
  });

  it("does not execute bubble phase when blocked", () => {
    const { registry, execute } = create_mock_registry();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => true,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown({
      metaKey: true,
      ctrlKey: false,
      key: "s",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(execute).not.toHaveBeenCalled();
  });

  it("uses custom hotkey config when provided", () => {
    const { registry, execute } = create_mock_registry();
    const custom_config: HotkeyConfig = {
      bindings: [
        {
          action_id: "test.action",
          key: "CmdOrCtrl+Y",
          phase: "capture",
          label: "Test Action",
          description: "Test",
          category: "general",
        },
      ],
    };

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => custom_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "y",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(execute).toHaveBeenCalledWith("test.action");
  });

  it("ignores number slots with modifiers other than cmdorctrl", () => {
    const { registry } = create_mock_registry();
    const on_switch_to_tab = vi.fn();
    const on_select_pinned_vault = vi.fn();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => true,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault,
      on_switch_to_tab,
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "1",
      altKey: true,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(on_switch_to_tab).not.toHaveBeenCalled();
    expect(on_select_pinned_vault).not.toHaveBeenCalled();
  });

  it("only selects pinned vault for slots 0-4", () => {
    const { registry } = create_mock_registry();
    const on_select_pinned_vault = vi.fn();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault,
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "6",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(on_select_pinned_vault).not.toHaveBeenCalled();
  });

  it("executes omnibar actions even when blocked if omnibar is open", () => {
    const { registry, execute } = create_mock_registry();

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => true,
      is_omnibar_open: () => true,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "o",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(execute).toHaveBeenCalled();
  });

  it("fires customized shortcut (rebound from default)", () => {
    const { registry, execute } = create_mock_registry();
    const customized_config: HotkeyConfig = {
      bindings: DEFAULT_HOTKEYS.map((b) =>
        b.action_id === "note.request_save"
          ? { ...b, key: "CmdOrCtrl+Shift+S" }
          : b,
      ),
    };

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => customized_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown({
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      key: "s",
      altKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(execute).toHaveBeenCalledWith("note.request_save");
  });

  it("does not fire original shortcut after rebinding", () => {
    const { registry, execute } = create_mock_registry();
    const customized_config: HotkeyConfig = {
      bindings: DEFAULT_HOTKEYS.map((b) =>
        b.action_id === "note.request_save"
          ? { ...b, key: "CmdOrCtrl+Shift+S" }
          : b,
      ),
    };

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => customized_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown({
      metaKey: true,
      ctrlKey: false,
      shiftKey: false,
      key: "s",
      altKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(execute).not.toHaveBeenCalled();
  });

  it("does not fire cleared shortcut", () => {
    const { registry, execute } = create_mock_registry();
    const cleared_config: HotkeyConfig = {
      bindings: DEFAULT_HOTKEYS.filter(
        (b) => b.action_id !== "ui.toggle_sidebar",
      ),
    };

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => cleared_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      key: "b",
      altKey: false,
      shiftKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);

    expect(execute).not.toHaveBeenCalled();
  });

  it("fires multiple customized shortcuts independently", () => {
    const { registry, execute } = create_mock_registry();
    const multi_custom_config: HotkeyConfig = {
      bindings: DEFAULT_HOTKEYS.map((b) => {
        if (b.action_id === "note.request_save") {
          return { ...b, key: "CmdOrCtrl+Shift+S" };
        }
        if (b.action_id === "tab.close") {
          return { ...b, key: "CmdOrCtrl+Shift+W" };
        }
        if (b.action_id === "ui.toggle_sidebar") {
          return { ...b, key: "CmdOrCtrl+Shift+B" };
        }
        return b;
      }),
    };

    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => multi_custom_config,
      is_enabled: () => true,
      is_blocked: () => false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => false,
      can_undo_delete: () => false,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete: vi.fn(),
    });

    shortcuts.handle_keydown({
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      key: "s",
      altKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(execute).toHaveBeenCalledWith("note.request_save");

    execute.mockClear();
    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      key: "w",
      altKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(execute).toHaveBeenCalledWith("tab.close");

    execute.mockClear();
    shortcuts.handle_keydown_capture({
      metaKey: true,
      ctrlKey: false,
      shiftKey: true,
      key: "b",
      altKey: false,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
    } as unknown as KeyboardEvent);
    expect(execute).toHaveBeenCalledWith("ui.toggle_sidebar");
  });
});

describe("Cmd/Ctrl+Z undo delete", () => {
  function setup(options: { can_undo_delete: boolean; is_blocked?: boolean }) {
    const { registry, execute } = create_mock_registry();
    const on_undo_delete = vi.fn();
    const shortcuts = use_keyboard_shortcuts({
      hotkeys_config: () => default_config,
      is_enabled: () => true,
      is_blocked: () => options.is_blocked ?? false,
      is_omnibar_open: () => false,
      is_hotkey_recorder_open: () => false,
      is_vault_switcher_open: () => false,
      is_terminal_focused: () => false,
      has_tabs: () => true,
      can_undo_delete: () => options.can_undo_delete,
      vim_nav_enabled: () => false,
      vim_nav_store: () => create_mock_vim_nav_store(),
      action_registry: registry,
      on_close_vault_switcher: vi.fn(),
      on_select_pinned_vault: vi.fn(),
      on_switch_to_tab: vi.fn(),
      on_undo_delete,
    });
    return { shortcuts, execute, on_undo_delete };
  }

  function undo_key_on(target: HTMLElement, overrides = {}) {
    document.body.append(target);
    const event = new KeyboardEvent("keydown", {
      key: "z",
      code: "KeyZ",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
      ...overrides,
    });
    target.dispatchEvent(event);
    target.remove();
    return event;
  }

  function editor_element() {
    const element = document.createElement("div");
    element.contentEditable = "true";
    // jsdom does not implement isContentEditable.
    Object.defineProperty(element, "isContentEditable", { value: true });
    return element;
  }

  function tree_row() {
    const element = document.createElement("div");
    element.tabIndex = 0;
    return element;
  }

  function dispatch(
    shortcuts: ReturnType<typeof setup>["shortcuts"],
    target: HTMLElement,
    overrides = {},
  ) {
    const listener = (event: Event) => {
      shortcuts.handle_keydown(event as KeyboardEvent);
    };
    document.addEventListener("keydown", listener);
    const event = undo_key_on(target, overrides);
    document.removeEventListener("keydown", listener);
    return event;
  }

  it("leaves the key to the editor's own undo when focus is in an editor", () => {
    const { shortcuts, on_undo_delete } = setup({ can_undo_delete: true });

    const event = dispatch(shortcuts, editor_element());

    expect(on_undo_delete).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it.each(["input", "textarea"])("leaves the key to a focused %s", (tag) => {
    const { shortcuts, on_undo_delete } = setup({ can_undo_delete: true });

    const event = dispatch(shortcuts, document.createElement(tag));

    expect(on_undo_delete).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("restores the last delete when focus is in the file tree", () => {
    const { shortcuts, on_undo_delete, execute } = setup({
      can_undo_delete: true,
    });

    const event = dispatch(shortcuts, tree_row());

    expect(on_undo_delete).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
    expect(execute).not.toHaveBeenCalled();
  });

  it("restores with Cmd+Z too", () => {
    const { shortcuts, on_undo_delete } = setup({ can_undo_delete: true });

    dispatch(shortcuts, tree_row(), { ctrlKey: false, metaKey: true });

    expect(on_undo_delete).toHaveBeenCalledTimes(1);
  });

  it("does nothing when there is no delete to undo", () => {
    const { shortcuts, on_undo_delete } = setup({ can_undo_delete: false });

    const event = dispatch(shortcuts, tree_row());

    expect(on_undo_delete).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(false);
  });

  it("does nothing for redo (Shift) or while a dialog blocks shortcuts", () => {
    const redo = setup({ can_undo_delete: true });
    dispatch(redo.shortcuts, tree_row(), { shiftKey: true });
    expect(redo.on_undo_delete).not.toHaveBeenCalled();

    const blocked = setup({ can_undo_delete: true, is_blocked: true });
    dispatch(blocked.shortcuts, tree_row());
    expect(blocked.on_undo_delete).not.toHaveBeenCalled();
  });
});
