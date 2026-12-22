/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
vi.mock(
  "$lib/components/ui/context-menu",
  async () => import("../../../helpers/ui_stubs/context_menu_full"),
);

import { DEFAULT_HOTKEYS, type HotkeyBinding } from "$lib/features/hotkey";
import { FIXED_EDITOR_KEYS } from "$lib/features/editor/ui/formatting_shortcuts";
import { render_editor_context_menu } from "../../../helpers/editor_context_menu_harness";

function item_text(label: string): string {
  const item = Array.from(document.querySelectorAll("button")).find((button) =>
    button.textContent?.trim().startsWith(label),
  );
  return item?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function with_duplicate_key(key: string): HotkeyBinding[] {
  return DEFAULT_HOTKEYS.map((binding) =>
    binding.action_id === "editor.duplicate_block"
      ? { ...binding, key }
      : binding,
  );
}

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

describe("editor context menu key hints", () => {
  it.each([
    ["Linux x86_64", "Copy Ctrl+C", "Duplicate Ctrl+Shift+Y"],
    ["MacIntel", "Copy ⌘+C", "Duplicate ⌘+⇧+Y"],
  ])("use the names of the platform %s", (platform, copy, duplicate) => {
    vi.stubGlobal("navigator", { platform });
    const menu = render_editor_context_menu({
      hotkeys: with_duplicate_key("CmdOrCtrl+Shift+Y"),
    });
    expect(item_text("Copy")).toBe(copy);
    expect(item_text("Duplicate")).toBe(duplicate);
    menu.cleanup();
  });

  it("show no key for Duplicate when it has none", () => {
    const menu = render_editor_context_menu();
    expect(item_text("Duplicate")).toBe("Duplicate");
    menu.cleanup();
  });
});

it("the app takes no key that the editor keeps for itself", () => {
  const app_keys = new Set(DEFAULT_HOTKEYS.map((binding) => binding.key));
  const taken = Object.values(FIXED_EDITOR_KEYS).filter((key) =>
    app_keys.has(key),
  );
  expect(taken).toEqual([]);
});
