/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
vi.mock(
  "$lib/app/bootstrap/ui/app_shell_dialogs.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
vi.mock(
  "$lib/app/bootstrap/ui/workspace_layout.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
vi.mock(
  "$lib/features/window/ui/custom_title_bar.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
vi.mock(
  "$lib/components/ui/dialog/index.js",
  async () => import("../helpers/ui_stubs/dialog"),
);
import AppShell from "$lib/app/bootstrap/ui/app_shell.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { DEFAULT_HOTKEYS, HotkeyRecorderDialog } from "$lib/features/hotkey";
import type { HotkeyConflict } from "$lib/features/hotkey";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";

type Setup = ReturnType<typeof setup>;

function setup() {
  const stores = create_app_stores();
  stores.vault.set_vault(create_test_vault());
  stores.ui.set_hotkeys_config({ bindings: DEFAULT_HOTKEYS });
  stores.tab.open_document_tab("a.pdf", "a", "pdf");
  const execute = vi.fn().mockResolvedValue(undefined);
  const shell = render_with_app_context(AppShell, {
    app_context: { stores, action_registry: { execute } as never },
  });

  const target = document.createElement("div");
  document.body.appendChild(target);
  const on_record = vi.fn();
  const dialog = mount(HotkeyRecorderDialog, {
    target,
    props: {
      get open() {
        return stores.ui.hotkey_recorder.open;
      },
      get action_id() {
        return stores.ui.hotkey_recorder.action_id;
      },
      get current_key() {
        return stores.ui.hotkey_recorder.current_key;
      },
      get pending_key() {
        return stores.ui.hotkey_recorder.pending_key;
      },
      get conflict() {
        return stores.ui.hotkey_recorder.conflict;
      },
      get error() {
        return stores.ui.hotkey_recorder.error;
      },
      on_record,
      on_save: vi.fn(),
      on_cancel: vi.fn(),
    },
  });

  function set_recorder(open: boolean, conflict: HotkeyConflict | null = null) {
    flushSync(() => {
      stores.ui.hotkey_recorder = {
        open,
        action_id: ACTION_IDS.help_open,
        current_key: "F1",
        pending_key: conflict?.key ?? "F1",
        conflict,
        error: null,
      };
    });
  }

  function capture_area(): HTMLElement {
    const area = target.querySelector<HTMLElement>('[role="textbox"]');
    if (!area) throw new Error("the recorder is not open");
    return area;
  }

  function press(element: Element, init: KeyboardEventInit): KeyboardEvent {
    const event = new KeyboardEvent("keydown", {
      ...init,
      bubbles: true,
      cancelable: true,
    });
    flushSync(() => element.dispatchEvent(event));
    return event;
  }

  execute.mockClear();
  return {
    execute,
    on_record,
    target,
    set_recorder,
    capture_area,
    press,
    cleanup() {
      void unmount(dialog);
      shell.cleanup();
    },
  };
}

describe("hotkey recorder", () => {
  let s: Setup;
  beforeEach(() => {
    s = setup();
  });
  afterEach(() => {
    s.cleanup();
    document.body.innerHTML = "";
  });

  it.each<[string, KeyboardEventInit]>([
    ["CmdOrCtrl+W", { key: "w", code: "KeyW", ctrlKey: true }],
    ["CmdOrCtrl+W", { key: "w", code: "KeyW", metaKey: true }],
    [
      "CmdOrCtrl+Shift+D",
      { key: "D", code: "KeyD", ctrlKey: true, shiftKey: true },
    ],
    [
      "CmdOrCtrl+Alt+T",
      { key: "t", code: "KeyT", ctrlKey: true, altKey: true },
    ],
    ["CmdOrCtrl+1", { key: "1", code: "Digit1", ctrlKey: true }],
    ["CmdOrCtrl+9", { key: "9", code: "Digit9", metaKey: true }],
    ["CmdOrCtrl+S", { key: "s", code: "KeyS", ctrlKey: true }],
    ["F1", { key: "F1", code: "F1" }],
  ])("records %s, which is in use, and runs no action", (key, init) => {
    s.set_recorder(true);
    s.capture_area().focus();
    const event = s.press(s.capture_area(), init);

    expect(s.on_record).toHaveBeenCalledExactlyOnceWith(key);
    expect(s.execute).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it.each<[string, KeyboardEventInit]>([
    ["a capture key", { key: "w", code: "KeyW", ctrlKey: true }],
    ["a bubble key", { key: "n", code: "KeyN", ctrlKey: true }],
    ["a tab number", { key: "1", code: "Digit1", ctrlKey: true }],
  ])("consumes %s when it is open but not recording", (_label, init) => {
    s.set_recorder(true);
    s.capture_area().focus();
    s.press(s.capture_area(), { key: "y", code: "KeyY", ctrlKey: true });
    s.on_record.mockClear();

    const event = s.press(document.body, init);

    expect(s.on_record).not.toHaveBeenCalled();
    expect(s.execute).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it("records again after a click on Record New Key", () => {
    s.set_recorder(true);
    s.capture_area().focus();
    s.press(s.capture_area(), { key: "y", code: "KeyY", ctrlKey: true });
    s.on_record.mockClear();

    const button = Array.from(s.target.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Record New Key"),
    );
    button?.focus();
    flushSync(() => button?.click());
    expect(document.activeElement).toBe(s.capture_area());
    s.press(document.activeElement ?? document.body, {
      key: "w",
      code: "KeyW",
      ctrlKey: true,
    });

    expect(s.on_record).toHaveBeenCalledExactlyOnceWith("CmdOrCtrl+W");
  });

  it("names the action that loses the key", () => {
    s.set_recorder(true, {
      key: "CmdOrCtrl+W",
      existing_action_id: ACTION_IDS.tab_close,
      existing_label: "Close Tab",
    });
    expect(s.target.textContent).toContain("Close Tab");
    expect(s.target.textContent).toContain("Saving will unbind it");
  });

  it("gives the keys back to the app after it closes", () => {
    s.set_recorder(true);
    s.set_recorder(false);
    s.press(document.body, { key: "w", code: "KeyW", ctrlKey: true });
    s.press(document.body, { key: "1", code: "Digit1", ctrlKey: true });
    expect(s.execute.mock.calls).toEqual([
      [ACTION_IDS.tab_close],
      [ACTION_IDS.tab_activate_by_index, 0],
    ]);
  });
});
