/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import HotkeysPanel from "$lib/features/hotkey/ui/hotkeys_panel.svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { DEFAULT_HOTKEYS } from "$lib/features/hotkey";
import type { HotkeyBinding } from "$lib/features/hotkey";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";

let cleanup = () => {};
afterEach(() => {
  cleanup();
});

function conflict_rows(bindings: HotkeyBinding[]): number {
  const target = document.createElement("div");
  const app = mount(HotkeysPanel, {
    target,
    props: {
      config: { bindings },
      on_edit: vi.fn(),
      on_clear: vi.fn(),
      on_reset_single: vi.fn(),
      on_reset_all: vi.fn(),
    },
  });
  flushSync();
  cleanup = () => void unmount(app);
  return target.querySelectorAll(".HotkeysPanel__row--conflict").length;
}

it("marks no default hotkey", () => {
  expect(conflict_rows(DEFAULT_HOTKEYS)).toBe(0);
});

it("marks two actions with one key in different phases", () => {
  const bindings = DEFAULT_HOTKEYS.map((binding) =>
    binding.action_id === ACTION_IDS.tab_close
      ? { ...binding, key: "CmdOrCtrl+S" }
      : binding,
  );
  expect(conflict_rows(bindings)).toBe(2);
});
