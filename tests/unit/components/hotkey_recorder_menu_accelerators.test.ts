/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/components/ui/dialog/index.js",
  async () => import("../helpers/ui_stubs/dialog"),
);
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import {
  DEFAULT_HOTKEYS,
  HotkeyRecorderDialog,
  HotkeyService,
  register_hotkey_actions,
} from "$lib/features/hotkey";
import type { MenuPort } from "$lib/features/hotkey";
import { create_menu_accelerators_reactor } from "$lib/reactors/menu_accelerators.reactor.svelte";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";

type Setup = ReturnType<typeof setup>;

function setup() {
  const stores = create_app_stores();
  const set_menu_accelerators = vi.fn<MenuPort["set_menu_accelerators"]>(() =>
    Promise.resolve(),
  );
  const hotkey = new HotkeyService({} as never, stores.op, () => 0, {
    set_menu_accelerators,
  });
  const registry = new ActionRegistry();
  register_hotkey_actions({
    registry,
    stores,
    services: { hotkey },
  } as unknown as ActionRegistrationInput);
  const stop_reactor = create_menu_accelerators_reactor(stores.ui, hotkey);

  const target = document.createElement("div");
  document.body.appendChild(target);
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
      on_record: (key: string) =>
        void registry.execute(ACTION_IDS.hotkey_set_binding, {
          action_id: ACTION_IDS.help_open,
          key,
          phase: "capture",
        }),
      on_save: vi.fn(),
      on_cancel: () => void registry.execute(ACTION_IDS.hotkey_close_editor),
    },
  });

  async function settle() {
    flushSync();
    await new Promise((resolve) => setTimeout(resolve, 0));
    flushSync();
  }

  return {
    stores,
    target,
    settle,
    recording_states: () => set_menu_accelerators.mock.calls.map((c) => c[1]),
    last_accelerators: () => set_menu_accelerators.mock.lastCall?.[0],
    async open() {
      stores.ui.set_hotkeys_config({ bindings: DEFAULT_HOTKEYS });
      await registry.execute(ACTION_IDS.hotkey_open_editor, {
        action_id: ACTION_IDS.help_open,
        current_key: "F1",
      });
      await settle();
    },
    async press(init: KeyboardEventInit) {
      const area = target.querySelector<HTMLElement>('[role="textbox"]');
      if (!area) throw new Error("the recorder is not open");
      area.focus();
      area.dispatchEvent(
        new KeyboardEvent("keydown", {
          ...init,
          bubbles: true,
          cancelable: true,
        }),
      );
      await settle();
    },
    cleanup() {
      void unmount(dialog);
      stop_reactor();
    },
  };
}

describe("native menu accelerators and the hotkey recorder", () => {
  let s: Setup;
  beforeEach(async () => {
    s = setup();
    await s.open();
  });
  afterEach(() => {
    s.cleanup();
    document.body.innerHTML = "";
  });

  it("turns the accelerators off when the recorder opens", () => {
    expect(s.recording_states().at(-1)).toBe(true);
  });

  it.each<[string, (s: Setup) => Promise<void> | void]>([
    [
      "a captured key",
      (s) => s.press({ key: "y", code: "KeyY", ctrlKey: true, altKey: true }),
    ],
    [
      "Cancel",
      (s) => {
        const cancel = Array.from(s.target.querySelectorAll("button")).find(
          (button) => button.textContent?.trim() === "Cancel",
        );
        if (!cancel) throw new Error("the Cancel button is missing");
        cancel.click();
      },
    ],
    [
      "a reset of the recorder state",
      (s) => {
        s.stores.ui.hotkey_recorder = {
          ...s.stores.ui.hotkey_recorder,
          open: false,
        };
      },
    ],
  ])("turns them on again after %s", async (_label, close) => {
    await close(s);
    await s.settle();

    expect(s.stores.ui.hotkey_recorder.open).toBe(false);
    expect(s.recording_states().at(-1)).toBe(false);
    expect(s.last_accelerators()).toMatchObject({ "tab.close": "CmdOrCtrl+W" });
  });

  it("keeps them off while the recorder shows an error or a conflict", async () => {
    await s.press({ key: "q", code: "KeyQ", ctrlKey: true });
    expect(s.target.textContent).toContain("reserved");
    expect(s.recording_states().at(-1)).toBe(true);
  });

  it("does not sync again when only the recorder's content changes", async () => {
    const before = s.recording_states().length;
    s.stores.ui.hotkey_recorder = {
      ...s.stores.ui.hotkey_recorder,
      pending_key: "CmdOrCtrl+Y",
    };
    await s.settle();
    expect(s.recording_states().length).toBe(before);
  });
});
