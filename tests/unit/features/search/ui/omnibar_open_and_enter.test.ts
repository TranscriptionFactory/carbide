/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "svelte";
import {
  flushSync,
  mount,
  unmount,
} from "../../../helpers/svelte_client_runtime";
import { create_replaceable_props } from "../../../helpers/reactive_props.svelte";
import { create_test_note } from "../../../helpers/test_fixtures";

vi.mock(
  "$lib/components/ui/dialog/index.js",
  async () => import("../../../helpers/ui_stubs/dialog"),
);

import Omnibar from "$lib/features/search/ui/omnibar.svelte";
import type { OmnibarItem } from "$lib/shared/types/search";

type OmnibarProps = ComponentProps<typeof Omnibar>;

let cleanup: (() => void) | null = null;

const alpha: OmnibarItem = {
  kind: "note",
  note: create_test_note("alpha", "Alpha"),
  score: 1,
};

function command_item(id: string, label: string): OmnibarItem {
  return {
    kind: "command",
    command: { id, label, description: "", keywords: [], icon: "search" },
    score: 0,
  };
}

function render_omnibar(overrides: Partial<OmnibarProps>) {
  const on_confirm = vi.fn();
  const { props } = create_replaceable_props<OmnibarProps>({
    open: true,
    query: "",
    selected_index: 0,
    is_searching: false,
    search_failed: false,
    scope: "current_vault",
    file_type_filters: [],
    kind_filters: [],
    sort_mode: "relevance",
    sort_ascending: true,
    items: [],
    recent_notes: [],
    recent_command_ids: [],
    hotkeys_config: { bindings: [] },
    has_multiple_vaults: false,
    on_open_change: vi.fn(),
    on_query_change: vi.fn(),
    on_selected_index_change: vi.fn(),
    on_scope_change: vi.fn(),
    on_toggle_file_type_filter: vi.fn(),
    on_toggle_kind_filter: vi.fn(),
    on_sort_mode_change: vi.fn(),
    on_toggle_sort_order: vi.fn(),
    on_clear_filters: vi.fn(),
    on_confirm,
    on_view_as_graph: vi.fn(),
    ...overrides,
  } as OmnibarProps);
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(Omnibar, { target, props });
  cleanup = () => {
    void unmount(app);
    target.remove();
  };
  flushSync();
  return { target, on_confirm };
}

function press_enter() {
  window.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
}

function titles(target: HTMLElement) {
  return [...target.querySelectorAll(".Omnibar__item-title")].map(
    (element) => element.textContent,
  );
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  cleanup?.();
  cleanup = null;
});

describe("omnibar input selection on open", () => {
  it.each([
    ["budget", 0, 6],
    [">", 1, 1],
  ])("opens %j with the selection %i to %i", async (query, start, end) => {
    const { target } = render_omnibar({ query });
    await new Promise((resolve) => setTimeout(resolve, 5));
    const input = target.querySelector("input");
    expect(document.activeElement).toBe(input);
    expect([input?.selectionStart, input?.selectionEnd]).toEqual([start, end]);
  });
});

describe("omnibar Enter", () => {
  it.each([[[alpha]], [[]]])(
    "asks for the pending result while a search runs",
    (items) => {
      const { on_confirm } = render_omnibar({
        query: "beta",
        items,
        is_searching: true,
      });
      press_enter();
      expect(on_confirm).toHaveBeenCalledExactlyOnceWith(null);
    },
  );

  it("opens nothing in the all-vaults list while a search runs", () => {
    const { on_confirm } = render_omnibar({
      query: "beta",
      scope: "all_vaults",
      is_searching: true,
    });
    press_enter();
    expect(on_confirm).not.toHaveBeenCalled();
  });

  it("opens the selected row when the search is done", () => {
    const { on_confirm } = render_omnibar({ query: "alpha", items: [alpha] });
    press_enter();
    expect(on_confirm).toHaveBeenCalledExactlyOnceWith(alpha);
  });
});

describe("omnibar command list without a query", () => {
  const items = [
    command_item("open_settings", "Settings"),
    command_item("my_plugin:run", "Run My Plugin"),
  ];

  it.each(["", ">"])(
    "lists only the offered commands for %j, plugins included, most recent first",
    (query) => {
      const { target } = render_omnibar({
        query,
        items,
        recent_command_ids: ["my_plugin:run"],
      });
      expect(titles(target)).toEqual(["Run My Plugin", "Settings"]);
      expect(target.textContent).toContain("Plugin");
    },
  );
});

describe("omnibar kind filter chips", () => {
  const chips = (target: HTMLElement) =>
    [...target.querySelectorAll(".Omnibar__active-chip")].map((chip) =>
      chip.textContent?.trim(),
    );

  it("shows the filter for notes, and hides it in the command palette", () => {
    const notes = render_omnibar({ query: "a", kind_filters: ["notes"] });
    expect(chips(notes.target)).toEqual(["Notes"]);
    cleanup?.();

    const palette = render_omnibar({
      query: ">",
      kind_filters: ["notes"],
      items: [command_item("git_push", "Git Push")],
    });
    expect(chips(palette.target)).toEqual([]);
    expect(titles(palette.target)).toEqual(["Git Push"]);
  });
});
