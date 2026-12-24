/** @vitest-environment jsdom */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import { render_editor_context_menu } from "../../../helpers/editor_context_menu_harness";

let menu: ReturnType<typeof render_editor_context_menu> | null = null;

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.getAnimations = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(async () => {
  menu?.cleanup();
  menu = null;
  await new Promise((resolve) => setTimeout(resolve, 60));
  document.body.innerHTML = "";
});

async function right_click_text(shiftKey: boolean) {
  menu = render_editor_context_menu();
  const text = document.querySelector(
    '[data-slot="context-menu-trigger"] span',
  );
  if (!text) throw new Error("the menu trigger has no content");
  const event = new MouseEvent("contextmenu", {
    bubbles: true,
    cancelable: true,
    button: 2,
    shiftKey,
  });
  text.dispatchEvent(event);
  await new Promise((resolve) => setTimeout(resolve, 60));
  return {
    system_menu_opens: !event.defaultPrevented,
    app_menu_opens: document.querySelector('[role="menu"]') !== null,
  };
}

// The real menu component: it stops the system menu with its own handler.
describe("right-click in the editor", () => {
  it("opens the app menu", async () => {
    expect(await right_click_text(false)).toEqual({
      system_menu_opens: false,
      app_menu_opens: true,
    });
  });

  it("leaves the system menu to Shift+right-click", async () => {
    expect(await right_click_text(true)).toEqual({
      system_menu_opens: true,
      app_menu_opens: false,
    });
  });
});
