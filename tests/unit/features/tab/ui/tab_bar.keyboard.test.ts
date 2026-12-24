/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
vi.mock(
  "$lib/components/ui/tooltip/index.js",
  async () => import("../../../helpers/ui_stubs/tooltip"),
);
vi.mock(
  "$lib/components/ui/context-menu",
  async () => import("../../../helpers/ui_stubs/context_menu"),
);

import { ACTION_IDS } from "$lib/app";
import { create_open_note_state } from "../../../helpers/test_fixtures";
import {
  get_all_by_testid,
  install_dom_stubs,
  make_note_meta,
  make_note_tab,
  render_tab_bar,
} from "./tab_bar_fixture";

beforeEach(() => {
  install_dom_stubs();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function press(element: HTMLElement, key: string) {
  element.focus();
  element.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
}

describe("tab_bar.svelte keyboard", () => {
  function tab_stops() {
    const bar = get_all_by_testid("tab-bar")[0];
    if (!bar) throw new Error("expected a tab bar");
    const parts = bar.querySelectorAll<HTMLElement>(
      '[role="tab"], .TabBar__close-btn, .TabBar__scroll-btn',
    );
    return [bar, ...parts].filter((element) => element.tabIndex === 0);
  }

  const three_tabs = () => [
    make_note_tab("a"),
    make_note_tab("b"),
    make_note_tab("c"),
  ];

  function tab_at(index: number): HTMLElement {
    const tab = get_all_by_testid("tab-bar-tab")[index];
    if (!tab) throw new Error(`expected tab ${String(index)}`);
    return tab;
  }

  it.each(["primary", "secondary"] as const)(
    "has one Tab stop, the active tab, in the %s pane",
    (pane) => {
      const view = render_tab_bar({
        tabs: [
          make_note_tab("other", {
            pane: pane === "primary" ? "secondary" : "primary",
          }),
          ...three_tabs().map((tab) => ({ ...tab, pane })),
        ],
        pane,
        active_tab_id: pane === "primary" ? "b" : null,
        secondary_active_tab_id: pane === "secondary" ? "b" : null,
      });

      expect(tab_stops().map((element) => element.dataset.tabId)).toEqual([
        "b",
      ]);

      view.cleanup();
    },
  );

  it("keeps the first tab as the Tab stop when no tab is active", () => {
    const view = render_tab_bar({ tabs: three_tabs() });

    expect(tab_stops()).toEqual([tab_at(0)]);

    view.cleanup();
  });

  it.each([
    [1, "ArrowRight", 2],
    [2, "ArrowRight", 0],
    [1, "ArrowLeft", 0],
    [0, "ArrowLeft", 2],
    [1, "Home", 0],
    [0, "End", 2],
  ])("moves the focus from tab %i with %s to tab %i", (from, key, to) => {
    const view = render_tab_bar({ tabs: three_tabs(), active_tab_id: "b" });

    press(tab_at(from), key);

    expect(document.activeElement).toBe(tab_at(to));
    expect(view.execute).not.toHaveBeenCalled();

    view.cleanup();
  });

  it("leaves an arrow key with a modifier to the hotkeys", () => {
    const view = render_tab_bar({ tabs: three_tabs(), active_tab_id: "b" });
    tab_at(1).focus();
    const event = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      altKey: true,
      bubbles: true,
      cancelable: true,
    });

    tab_at(1).dispatchEvent(event);

    expect(event.defaultPrevented).toBe(false);
    expect(document.activeElement).toBe(tab_at(1));

    view.cleanup();
  });

  it("closes the focused tab with Delete and keeps the focus in the strip", async () => {
    const view = render_tab_bar({ tabs: three_tabs(), active_tab_id: "b" });
    view.execute.mockImplementation((id: string, tab_id: string) => {
      if (id === ACTION_IDS.tab_close) view.stores.tab.close_tab(tab_id);
      return Promise.resolve();
    });

    press(tab_at(2), "Delete");

    expect(view.execute.mock.calls).toEqual([[ACTION_IDS.tab_close, "c"]]);
    await vi.waitFor(() => {
      expect(get_all_by_testid("tab-bar-tab")).toHaveLength(2);
      expect(document.activeElement).toBe(tab_at(1));
    });

    view.cleanup();
  });

  it("dispatches tab_activate on Enter", () => {
    const view = render_tab_bar({
      tabs: [make_note_tab("a"), make_note_tab("b")],
      active_tab_id: "a",
    });

    const tabs = get_all_by_testid("tab-bar-tab");
    if (!tabs[1]) throw new Error("expected second tab");
    press(tabs[1], "Enter");

    expect(view.execute).toHaveBeenCalledWith(ACTION_IDS.tab_activate, "b");

    view.cleanup();
  });

  it("dispatches tab_activate on Space", () => {
    const view = render_tab_bar({
      tabs: [make_note_tab("a"), make_note_tab("b")],
      active_tab_id: "a",
    });

    const tabs = get_all_by_testid("tab-bar-tab");
    if (!tabs[1]) throw new Error("expected second tab");
    press(tabs[1], " ");

    expect(view.execute).toHaveBeenCalledWith(ACTION_IDS.tab_activate, "b");

    view.cleanup();
  });

  it("does not dispatch on Enter for the already-active tab", () => {
    const view = render_tab_bar({
      tabs: [make_note_tab("a")],
      active_tab_id: "a",
    });
    view.stores.editor.set_open_note(
      create_open_note_state(make_note_meta("a.md")),
    );

    const tabs = get_all_by_testid("tab-bar-tab");
    if (!tabs[0]) throw new Error("expected tab");
    press(tabs[0], "Enter");

    expect(view.execute).not.toHaveBeenCalled();

    view.cleanup();
  });
});
