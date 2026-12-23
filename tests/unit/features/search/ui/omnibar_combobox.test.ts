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
import Omnibar from "$lib/features/search/ui/omnibar.svelte";
import type { OmnibarItem } from "$lib/shared/types/search";

type OmnibarProps = ComponentProps<typeof Omnibar>;

let cleanup: (() => void) | null = null;

const items: OmnibarItem[] = ["my first note", "second"].map((path) => ({
  kind: "note",
  note: create_test_note(path, path),
  score: 1,
}));

// The real dialog: its title is what a screen reader announces.
function render_omnibar(overrides: Partial<OmnibarProps>) {
  const on_query_change = vi.fn();
  const on_confirm = vi.fn();
  const { props } = create_replaceable_props<OmnibarProps>({
    open: true,
    query: "note",
    selected_index: 0,
    is_searching: false,
    search_failed: false,
    scope: "current_vault",
    file_type_filters: [],
    kind_filters: [],
    sort_mode: "relevance",
    sort_ascending: true,
    items,
    recent_notes: [],
    recent_command_ids: [],
    hotkeys_config: { bindings: [] },
    has_multiple_vaults: false,
    on_open_change: vi.fn(),
    on_query_change,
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
  });
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(Omnibar, { target, props });
  cleanup = () => {
    void unmount(app);
    target.remove();
  };
  flushSync();
  const input = () => {
    const element = document.querySelector<HTMLInputElement>(".Omnibar input");
    if (!element) throw new Error("The omnibar input did not render");
    return element;
  };
  return { input, on_query_change, on_confirm };
}

function active_option(input: HTMLInputElement) {
  const id = input.getAttribute("aria-activedescendant");
  return id === null ? null : document.getElementById(id);
}

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(async () => {
  cleanup?.();
  cleanup = null;
  // bits-ui releases its scroll lock on a timer that needs the document.
  await new Promise((resolve) => setTimeout(resolve, 50));
  document.body.innerHTML = "";
});

describe("omnibar for a screen reader", () => {
  it("gives the dialog a name", () => {
    render_omnibar({});
    const dialog = document.querySelector('[role="dialog"]');
    const title = document.getElementById(
      dialog?.getAttribute("aria-labelledby") ?? "",
    );
    expect(title?.textContent.trim()).toBe("Search");
  });

  it("ties the focused input to the list and to the selected row", () => {
    const { input } = render_omnibar({ selected_index: 1 });
    expect(input().getAttribute("role")).toBe("combobox");
    expect(input().getAttribute("aria-expanded")).toBe("true");
    const list = document.getElementById(
      input().getAttribute("aria-controls") ?? "",
    );
    expect(list?.getAttribute("role")).toBe("listbox");
    const option = active_option(input());
    expect(option?.getAttribute("aria-selected")).toBe("true");
    expect(option?.textContent).toContain("second");
  });

  it("uses IDs without spaces", () => {
    render_omnibar({});
    const ids = [...document.querySelectorAll('[role="option"]')].map(
      (option) => option.id,
    );
    expect(ids).toHaveLength(2);
    expect(ids.filter((id) => /\s/.test(id))).toEqual([]);
  });

  it("points at a vault header in All Vaults", () => {
    const { input } = render_omnibar({
      scope: "all_vaults",
      items: [
        {
          kind: "cross_vault_note",
          note: create_test_note("a", "A"),
          vault_id: "v 1",
          vault_name: "Work vault",
          score: 1,
        },
      ],
    });
    expect(active_option(input())?.textContent).toContain("Work vault");
  });

  it("has no expanded list and no active row without rows", () => {
    const { input } = render_omnibar({ items: [] });
    expect(input().getAttribute("aria-expanded")).toBe("false");
    expect(input().hasAttribute("aria-activedescendant")).toBe(false);
  });

  it("keeps the list and its rows out of the Tab order", () => {
    render_omnibar({});
    const list = document.querySelector<HTMLElement>('[role="listbox"]');
    expect(list?.tabIndex).toBe(-1);
    for (const option of document.querySelectorAll<HTMLElement>(
      '[role="option"]',
    )) {
      expect(option.tabIndex).toBe(-1);
    }
  });
});

describe("omnibar result states", () => {
  const error = () =>
    document.querySelector<HTMLElement>('[data-testid="omnibar-search-error"]');
  const list_text = () => document.querySelector(".Omnibar")?.textContent ?? "";

  it("says that nothing was found", () => {
    render_omnibar({ items: [] });
    expect(list_text()).toContain("No results found");
    expect(error()).toBeNull();
  });

  it.each(["current_vault", "all_vaults"] as const)(
    "says that the search failed in the %s scope and searches again",
    (scope) => {
      const { on_query_change } = render_omnibar({
        items: [],
        scope,
        search_failed: true,
      });
      expect(error()?.getAttribute("role")).toBe("alert");
      expect(error()?.textContent).toContain("Search failed");
      expect(list_text()).not.toContain("No results");
      error()?.querySelector("button")?.click();
      expect(on_query_change.mock.calls).toEqual([["note"]]);
    },
  );

  it("shows the Create note row with the title and no graph button", () => {
    const row: OmnibarItem = { kind: "create_note", title: "Garden plan" };
    const { on_confirm } = render_omnibar({ items: [row] });
    const option = document.querySelector<HTMLElement>('[role="option"]');
    expect(option?.textContent.trim()).toBe('Create note "Garden plan"');
    expect(list_text()).not.toContain("View as graph");
    option?.click();
    expect(on_confirm.mock.calls).toEqual([[row]]);
  });
});
