import { describe, expect, it, vi } from "vitest";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_omnibar_actions } from "$lib/features/search/application/omnibar_actions";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { OutlineStore } from "$lib/features/outline";
import { as_note_path } from "$lib/shared/types/ids";

function harness() {
  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    outline: new OutlineStore(),
    notes: new NotesStore(),
  };
  const services = {
    editor: { scroll_to_line: vi.fn() },
    search: {
      reset_search_notes_operation: vi.fn(),
      search_omnibar: vi.fn().mockResolvedValue({ domain: "tags", items: [] }),
    },
  };
  register_omnibar_actions({
    registry,
    stores: stores as never,
    services: services as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
  });
  const scroll_to_heading = vi.fn();
  registry.register({
    id: ACTION_IDS.outline_scroll_to_heading,
    label: "h",
    execute: scroll_to_heading,
  });
  return { registry, stores, services, scroll_to_heading };
}

async function type(h: ReturnType<typeof harness>, query: string) {
  vi.useFakeTimers();
  stores_open(h);
  await h.registry.execute(ACTION_IDS.omnibar_set_query, query);
  await vi.advanceTimersByTimeAsync(200);
  vi.useRealTimers();
}

function stores_open(h: ReturnType<typeof harness>) {
  h.stores.ui.omnibar = { ...h.stores.ui.omnibar, open: true };
}

function open_note(h: ReturnType<typeof harness>) {
  h.stores.tab.open_tab(as_note_path("a.md"), "a");
}

const headings = [
  { id: "h1", level: 1, text: "Intro", pos: 0 },
  { id: "h2", level: 2, text: "Setup steps", pos: 10 },
];

describe("omnibar @ headings", () => {
  it("lists all headings for a bare @", async () => {
    const h = harness();
    open_note(h);
    h.stores.outline.set_headings(headings, "a.md");
    await type(h, "@");
    expect(h.stores.search.omnibar_items.map((i) => i.kind)).toEqual([
      "heading",
      "heading",
    ]);
  });

  it("filters headings case-insensitively", async () => {
    const h = harness();
    open_note(h);
    h.stores.outline.set_headings(headings, "a.md");
    await type(h, "@SET");
    expect(h.stores.search.omnibar_items).toEqual([
      { kind: "heading", heading_id: "h2", text: "Setup steps", level: 2 },
    ]);
  });

  it("shows a hint without an active note", async () => {
    const h = harness();
    await type(h, "@x");
    expect(h.stores.search.omnibar_items[0]?.kind).toBe("hint");
  });

  it("shows the no-note hint while a non-note tab is active", async () => {
    const h = harness();
    open_note(h);
    h.stores.outline.set_headings(headings, "a.md");
    h.stores.tab.open_graph_tab("graph", "Graph");
    await type(h, "@");
    expect(h.stores.search.omnibar_items).toEqual([
      expect.objectContaining({ kind: "hint", message: "Open a note first" }),
    ]);
  });

  it("shows a hint for a note without headings", async () => {
    const h = harness();
    open_note(h);
    await type(h, "@");
    expect(h.stores.search.omnibar_items[0]).toMatchObject({
      kind: "hint",
      message: "This note has no headings",
    });
  });

  it("scrolls to the chosen heading and closes", async () => {
    const h = harness();
    await h.registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "heading",
      heading_id: "h2",
      text: "Setup steps",
      level: 2,
    });
    expect(h.scroll_to_heading).toHaveBeenCalledWith("h2");
    expect(h.stores.ui.omnibar.open).toBe(false);
  });
});

describe("omnibar : line", () => {
  it.each(["", "abc", "0", "-3", "4.5"])("hints for %j", async (text) => {
    const h = harness();
    open_note(h);
    await type(h, `:${text}`);
    expect(h.stores.search.omnibar_items[0]?.kind).toBe("hint");
  });

  it("offers one row for a positive integer", async () => {
    const h = harness();
    open_note(h);
    await type(h, ":42");
    expect(h.stores.search.omnibar_items).toEqual([{ kind: "line", line: 42 }]);
  });

  it("shows an empty-state hint without an active note", async () => {
    const h = harness();
    await type(h, ":42");
    expect(h.stores.search.omnibar_items[0]).toMatchObject({ kind: "hint" });
  });

  it("jumps with a 0-based line", async () => {
    const h = harness();
    await h.registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "line",
      line: 42,
    });
    expect(h.services.editor.scroll_to_line).toHaveBeenCalledWith(41);
    expect(h.stores.ui.omnibar.open).toBe(false);
  });
});

describe("omnibar # tags", () => {
  it("rewrites the input to #<tag> when a tag is chosen, staying open", async () => {
    const h = harness();
    stores_open(h);
    await h.registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "tag",
      tag: "projects",
      count: 3,
    });
    expect(h.stores.ui.omnibar.query).toBe("#projects");
    expect(h.stores.ui.omnibar.open).toBe(true);
  });

  it("shows service results for # queries unfiltered", async () => {
    const h = harness();
    const items = [{ kind: "tag" as const, tag: "a", count: 1 }];
    h.services.search.search_omnibar.mockResolvedValue({
      domain: "tags",
      items,
    });
    await type(h, "#");
    expect(h.stores.search.omnibar_items).toEqual(items);
  });

  it("keeps #planned routed as before", async () => {
    const h = harness();
    await type(h, "#planned foo");
    expect(h.services.search.search_omnibar).toHaveBeenCalledWith(
      "#planned foo",
      false,
      true,
      null,
    );
  });
});
