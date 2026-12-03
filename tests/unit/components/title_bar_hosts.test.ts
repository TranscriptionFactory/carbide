/** @vitest-environment jsdom */
import { describe, expect, it } from "vitest";
import { mount, unmount, flushSync } from "../helpers/svelte_client_runtime";
import MacosDragStrip from "$lib/features/window/ui/macos_drag_strip.svelte";
import TitleBarHarness from "../helpers/ui_stubs/title_bar_children_harness.svelte";

describe("macOS drag strip", () => {
  it("renders its children and no window buttons", () => {
    const target = document.createElement("div");
    document.body.appendChild(target);
    const app = mount(TitleBarHarness, {
      target,
      props: { host: MacosDragStrip },
    });
    flushSync();
    expect(target.querySelector('[data-testid="slot-child"]')).not.toBeNull();
    expect(target.querySelector('[aria-label="Close"]')).toBeNull();
    expect(
      target
        .querySelector(".MacosDragStrip")
        ?.hasAttribute("data-tauri-drag-region"),
    ).toBe(true);
    unmount(app);
    target.remove();
  });
});
