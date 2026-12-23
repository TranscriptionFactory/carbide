// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { DEFAULT_HOTKEYS } from "$lib/features/hotkey";
import type { HotkeyService } from "$lib/features/hotkey";
import { create_menu_accelerators_reactor } from "$lib/reactors/menu_accelerators.reactor.svelte";

function setup() {
  const ui_store = new UIStore();
  const sync_menu_accelerators = vi.fn(() => Promise.resolve());
  const cleanup = create_menu_accelerators_reactor(ui_store, {
    sync_menu_accelerators,
  } as unknown as HotkeyService);
  flushSync();
  return { ui_store, sync_menu_accelerators, cleanup };
}

describe("menu_accelerators.reactor", () => {
  it("waits for the hotkeys to load", () => {
    const { sync_menu_accelerators, cleanup } = setup();

    expect(sync_menu_accelerators).not.toHaveBeenCalled();
    cleanup();
  });

  it("syncs the menu when the hotkeys load and again on a rebind", () => {
    const { ui_store, sync_menu_accelerators, cleanup } = setup();

    const loaded = { bindings: DEFAULT_HOTKEYS };
    ui_store.set_hotkeys_config(loaded);
    flushSync();
    expect(sync_menu_accelerators).toHaveBeenCalledTimes(1);
    expect(sync_menu_accelerators).toHaveBeenLastCalledWith(loaded, false);

    const rebound = {
      bindings: DEFAULT_HOTKEYS.map((binding) =>
        binding.action_id === "omnibar.toggle"
          ? { ...binding, key: "CmdOrCtrl+P" }
          : binding,
      ),
    };
    ui_store.set_hotkeys_config(rebound);
    flushSync();
    expect(sync_menu_accelerators).toHaveBeenCalledTimes(2);
    expect(sync_menu_accelerators).toHaveBeenLastCalledWith(rebound, false);
    cleanup();
  });

  it("stops syncing after cleanup", () => {
    const { ui_store, sync_menu_accelerators, cleanup } = setup();
    cleanup();

    ui_store.set_hotkeys_config({ bindings: DEFAULT_HOTKEYS });
    flushSync();

    expect(sync_menu_accelerators).not.toHaveBeenCalled();
  });
});
