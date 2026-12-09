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
vi.mock(
  "$lib/components/ui/popover",
  async () => import("../../../helpers/ui_stubs/popover"),
);

import { flushSync } from "svelte";
import { ACTION_IDS } from "$lib/app";
import { pane_tab_id } from "$lib/features/tab/state/tab_store.svelte";
import {
  get_all_by_testid,
  get_by_testid,
  install_dom_stubs,
  make_note_tab,
  render_tab_bar,
} from "./tab_bar_fixture";

const side = (id: string) => pane_tab_id("secondary", id);

const SPLIT_TABS = [
  make_note_tab("a"),
  make_note_tab("b"),
  make_note_tab(side("c"), { pane: "secondary", note_path: "c.md" }),
  make_note_tab(side("d"), { pane: "secondary", note_path: "d.md" }),
];

beforeEach(() => {
  install_dom_stubs();
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function tab_ids(): (string | null)[] {
  return get_all_by_testid("tab-bar-tab").map((tab) =>
    tab.getAttribute("data-tab-id"),
  );
}

function active_tab_id(): string | null {
  return (
    get_all_by_testid("tab-bar-tab")
      .find((tab) => tab.getAttribute("aria-selected") === "true")
      ?.getAttribute("data-tab-id") ?? null
  );
}

describe("tab_bar.svelte per pane", () => {
  it.each([
    ["primary", ["a", "b"], "b"],
    ["secondary", [side("c"), side("d")], side("c")],
  ] as const)(
    "the %s strip lists only its pane's tabs and its own active tab",
    (pane, expected_ids, expected_active) => {
      const view = render_tab_bar({
        tabs: SPLIT_TABS,
        active_tab_id: "b",
        secondary_active_tab_id: side("c"),
        pane,
      });

      expect(tab_ids()).toEqual(expected_ids);
      expect(active_tab_id()).toBe(expected_active);
      expect(get_by_testid("tab-bar")?.dataset.pane).toBe(pane);

      view.cleanup();
    },
  );

  it("marks only the focused strip while split", () => {
    const view = render_tab_bar({ tabs: SPLIT_TABS, pane: "secondary" });
    view.stores.tab.set_active_pane("secondary");
    flushSync();

    expect(get_by_testid("tab-bar")?.dataset.focused).toBe("true");

    view.cleanup();
  });

  it("focuses its pane when its already-active tab is clicked", () => {
    const view = render_tab_bar({
      tabs: SPLIT_TABS,
      secondary_active_tab_id: side("c"),
      pane: "secondary",
    });
    view.stores.tab.set_active_pane("primary");

    get_all_by_testid("tab-bar-tab")[0]?.click();

    expect(view.execute).toHaveBeenCalledWith(
      ACTION_IDS.tab_set_active_pane,
      "secondary",
    );
    expect(view.execute).not.toHaveBeenCalledWith(
      ACTION_IDS.tab_activate,
      expect.anything(),
    );

    view.cleanup();
  });
});

describe("new tab menu", () => {
  function menu_rows(): string[] {
    return get_all_by_testid("new-tab-menu-item").map(
      (row) => row.textContent?.replace(/\s+/g, " ").trim() ?? "",
    );
  }

  it("lists the entries that have actions, with their current hotkeys", () => {
    const view = render_tab_bar({ tabs: [make_note_tab("a")] });
    view.stores.ui.hotkeys_config = {
      ...view.stores.ui.hotkeys_config,
      bindings: [
        {
          action_id: ACTION_IDS.note_create,
          key: "CmdOrCtrl+N",
          phase: "capture",
          label: "New note",
          description: "",
          category: "general",
        },
      ],
    } as typeof view.stores.ui.hotkeys_config;
    flushSync();

    const rows = menu_rows();
    expect(rows).toHaveLength(5);
    expect(rows[0]).toMatch(/^New Note \S+N$/);
    expect(rows.slice(1)).toEqual([
      "Today's Daily Note",
      "New Board",
      "New Drawing",
      "Reopen Closed Tab",
    ]);

    view.cleanup();
  });

  it("disables reopen while nothing was closed", () => {
    const view = render_tab_bar({ tabs: [make_note_tab("a")] });

    const reopen = get_all_by_testid("new-tab-menu-item")[4];
    expect((reopen as HTMLButtonElement | undefined)?.disabled).toBe(true);

    view.cleanup();
  });

  it("focuses its strip's pane before running the entry", async () => {
    const view = render_tab_bar({ tabs: SPLIT_TABS, pane: "secondary" });

    get_all_by_testid("new-tab-menu-item")[1]?.click();
    await vi.waitFor(() => {
      expect(view.execute).toHaveBeenCalledWith(
        ACTION_IDS.daily_notes_open_today,
      );
    });

    const calls: unknown[][] = view.execute.mock.calls;
    expect(calls.map((call) => call[0])).toEqual([
      ACTION_IDS.tab_set_active_pane,
      ACTION_IDS.daily_notes_open_today,
    ]);
    expect(view.execute.mock.calls[0]?.[1]).toBe("secondary");

    view.cleanup();
  });
});
