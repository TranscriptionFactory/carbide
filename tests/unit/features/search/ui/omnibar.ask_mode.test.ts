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

vi.mock(
  "$lib/components/ui/dialog/index.js",
  async () => import("../../../helpers/ui_stubs/dialog"),
);

import Omnibar from "$lib/features/search/ui/omnibar.svelte";
import type { OmnibarAskView } from "$lib/features/search/types/omnibar_ask";

type OmnibarProps = ComponentProps<typeof Omnibar>;

let mounted: Array<{ app: ReturnType<typeof mount>; target: HTMLElement }> = [];

function ask_view(): OmnibarAskView {
  return {
    draft: "",
    session: null,
    status: "idle",
    error: null,
    can_insert: false,
    provider_label: "claude",
    on_draft_change: vi.fn(),
    on_submit: vi.fn(),
    on_insert: vi.fn(),
    on_promote: vi.fn(),
    on_stop: vi.fn(),
    on_dismiss: vi.fn(),
    on_open_path: vi.fn(),
    on_open_url: vi.fn(),
  };
}

function render_omnibar(overrides: Partial<OmnibarProps> = {}) {
  const props: OmnibarProps = {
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
    on_confirm: vi.fn(),
    on_view_as_graph: vi.fn(),
    ...overrides,
  };

  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(Omnibar, { target, props });
  mounted.push({ app, target });
  flushSync();

  return {
    target,
    press_toggle() {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "a",
          code: "KeyA",
          altKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
      flushSync();
    },
    press(init: KeyboardEventInit) {
      const event = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      window.dispatchEvent(event);
      flushSync();
      return event;
    },
    filters_open() {
      return target.querySelector(".Omnibar__filter-overlay") !== null;
    },
    in_ask_mode() {
      return target.querySelector('[data-testid="omnibar-ask"]') !== null;
    },
  };
}

// jsdom does not implement scrollIntoView and the omnibar's selection effect
// calls it; installed and removed rather than saved and restored, because
// there is nothing there to restore.
beforeEach(() => {
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  Reflect.deleteProperty(Element.prototype, "scrollIntoView");
  for (const { app, target } of mounted) {
    void unmount(app);
    target.remove();
  }
  mounted = [];
  document.body.innerHTML = "";
});

const FILTERS_KEY = { key: "f", code: "KeyF", altKey: true };

describe("omnibar keys", () => {
  it.each([{ shiftKey: false }, { shiftKey: true }])(
    "leaves Tab (%o) to move focus",
    (modifier) => {
      const view = render_omnibar({ ask: ask_view() });

      const event = view.press({ key: "Tab", ...modifier });

      expect(event.defaultPrevented).toBe(false);
      expect(view.filters_open()).toBe(false);
      expect(view.in_ask_mode()).toBe(false);
    },
  );

  it("opens and closes filters on Alt+F", () => {
    const view = render_omnibar();

    expect(view.press(FILTERS_KEY).defaultPrevented).toBe(true);
    expect(view.filters_open()).toBe(true);

    view.press(FILTERS_KEY);
    expect(view.filters_open()).toBe(false);
  });

  it("matches the physical key, since Option+F types ƒ on macOS", () => {
    const view = render_omnibar();

    view.press({ key: "ƒ", code: "KeyF", altKey: true });

    expect(view.filters_open()).toBe(true);
  });

  it("opens and closes filters from the visible Filters button", () => {
    const view = render_omnibar();
    const toggle = view.target.querySelector<HTMLButtonElement>(
      '[data-testid="omnibar-filters-toggle"]',
    );

    toggle?.click();
    flushSync();
    expect(view.filters_open()).toBe(true);
    expect(toggle?.getAttribute("aria-pressed")).toBe("true");

    toggle?.click();
    flushSync();
    expect(view.filters_open()).toBe(false);
  });

  it("offers no filters in command mode", () => {
    const view = render_omnibar({ query: ">" });

    view.press(FILTERS_KEY);

    expect(view.filters_open()).toBe(false);
    expect(
      view.target.querySelector('[data-testid="omnibar-filters-toggle"]'),
    ).toBeNull();
  });

  it("Escape closes the filter layer first, then the omnibar", () => {
    const on_open_change = vi.fn();
    const view = render_omnibar({ on_open_change });

    view.press(FILTERS_KEY);
    view.press({ key: "Escape" });
    expect(view.filters_open()).toBe(false);
    expect(on_open_change).not.toHaveBeenCalled();

    view.press({ key: "Escape" });
    expect(on_open_change).toHaveBeenCalledWith(false);
  });

  it("keeps Tab moving focus inside the filter layer", () => {
    const view = render_omnibar();

    view.press(FILTERS_KEY);
    const event = view.press({ key: "Tab" });

    expect(event.defaultPrevented).toBe(false);
    expect(view.filters_open()).toBe(true);
  });

  it("does not confirm on Enter during IME composition", () => {
    const on_confirm = vi.fn();
    const view = render_omnibar({ query: "?tag:x", on_confirm });

    view.press({ key: "Enter", isComposing: true });
    expect(on_confirm).not.toHaveBeenCalled();

    view.press({ key: "Enter" });
    expect(on_confirm).toHaveBeenCalledOnce();
  });

  it("names the navigation keys, prefixes and filter key in the footer", () => {
    const view = render_omnibar();
    const footer = view.target.querySelector(".Omnibar__footer")?.textContent;

    for (const hint of ["↑", "↓", "↵", "esc", ">", "?", "Alt+F"]) {
      expect(footer).toContain(hint);
    }
    expect(footer).not.toContain("Tab");
  });
});

describe("omnibar Ask mode", () => {
  it("toggles into and back out of Ask on Alt+A", () => {
    const view = render_omnibar({ ask: ask_view() });

    expect(view.in_ask_mode()).toBe(false);

    view.press_toggle();
    expect(view.in_ask_mode()).toBe(true);

    view.press_toggle();
    expect(view.in_ask_mode()).toBe(false);
  });

  // The toggle must never live on a ⌘ chord: capture-phase global hotkeys
  // (editor_toggle_mode on CmdOrCtrl+/) win those before the omnibar's
  // bubble-phase listener runs.
  it("ignores the retired ⌘/ chord", () => {
    const view = render_omnibar({ ask: ask_view() });

    view.press({ key: "/", metaKey: true });

    expect(view.in_ask_mode()).toBe(false);
  });

  it("does not switch mode while the filter layer is open", () => {
    const on_clear_filters = vi.fn();
    const view = render_omnibar({ ask: ask_view(), on_clear_filters });

    view.press(FILTERS_KEY);
    view.press_toggle();

    expect(view.in_ask_mode()).toBe(false);
    expect(view.filters_open()).toBe(true);

    view.press({ key: "x" });

    expect(on_clear_filters).toHaveBeenCalledOnce();
    expect(view.in_ask_mode()).toBe(false);
  });

  it("offers the Ask segment in search mode so the surface is discoverable", () => {
    const view = render_omnibar({ ask: ask_view() });

    expect(
      view.target.querySelector('[data-testid="omnibar-ask-toggle"]'),
    ).not.toBeNull();
  });

  it("stays a pure search palette when no ask view is supplied", () => {
    const view = render_omnibar();

    view.press_toggle();

    expect(view.in_ask_mode()).toBe(false);
    expect(
      view.target.querySelector('[data-testid="omnibar-ask-toggle"]'),
    ).toBeNull();
  });

  it("carries the search query into the Ask draft", () => {
    const ask = ask_view();
    const view = render_omnibar({ ask, query: "hybrid retrieval" });

    view.press_toggle();

    expect(view.in_ask_mode()).toBe(true);
    expect(ask.on_draft_change).toHaveBeenCalledWith("hybrid retrieval");
  });

  it("carries the Ask draft back into the search query", () => {
    const on_query_change = vi.fn();
    const view = render_omnibar({
      ask: { ...ask_view(), draft: "what links here" },
      on_query_change,
    });

    view.press_toggle();
    view.press_toggle();

    expect(view.in_ask_mode()).toBe(false);
    expect(on_query_change).toHaveBeenCalledWith("what links here");
  });

  // A `>` query is a command invocation, not a question.
  it("leaves a command query behind rather than asking it", () => {
    const ask = ask_view();
    const view = render_omnibar({ ask, query: ">toggle theme" });

    view.press_toggle();

    expect(view.in_ask_mode()).toBe(true);
    expect(ask.on_draft_change).not.toHaveBeenCalled();
  });

  it("never clobbers a non-empty destination with an empty source", () => {
    const on_query_change = vi.fn();
    const view = render_omnibar({
      ask: ask_view(),
      query: "kept",
      on_query_change,
    });

    view.press_toggle();
    view.press_toggle();

    expect(on_query_change).not.toHaveBeenCalled();
  });
});
