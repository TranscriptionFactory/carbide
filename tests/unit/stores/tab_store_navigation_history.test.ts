import { describe, expect, it } from "vitest";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { as_note_path } from "$lib/shared/types/ids";
import type { Tab } from "$lib/features/tab";

function open(store: TabStore, path: string) {
  return store.open_tab(as_note_path(path), path);
}

function visited_tab_ids(store: TabStore): string[] {
  return store.navigation_history.entries.map((entry) => entry.tab_id);
}

describe("TabStore navigation history", () => {
  it("records opened and activated tabs in visit order", () => {
    const store = new TabStore();
    open(store, "a.md");
    open(store, "b.md");
    store.activate_tab("a.md");

    expect(visited_tab_ids(store)).toEqual(["a.md", "b.md", "a.md"]);
    expect(store.navigation_history.index).toBe(2);
  });

  it("keeps the note path so a closed note can be reopened", () => {
    const store = new TabStore();
    open(store, "a.md");
    store.open_graph_tab("graph", "Graph");

    expect(store.navigation_history.entries).toEqual([
      { tab_id: "a.md", note_path: "a.md" },
      { tab_id: "graph", note_path: null },
    ]);
  });

  it("does not record re-activating the active tab", () => {
    const store = new TabStore();
    open(store, "a.md");
    store.activate_tab("a.md");
    open(store, "a.md");

    expect(visited_tab_ids(store)).toEqual(["a.md"]);
  });

  it("records the tab that takes over when the active tab closes", () => {
    const store = new TabStore();
    open(store, "a.md");
    open(store, "b.md");
    store.close_tab("b.md");

    expect(visited_tab_ids(store)).toEqual(["a.md", "b.md", "a.md"]);
  });

  it("records nothing when a background tab closes", () => {
    const store = new TabStore();
    open(store, "a.md");
    open(store, "b.md");
    store.close_tab("a.md");

    expect(visited_tab_ids(store)).toEqual(["a.md", "b.md"]);
  });

  it("does not record an activation that lands on the cursor entry", () => {
    const store = new TabStore();
    open(store, "a.md");
    open(store, "b.md");
    open(store, "c.md");

    store.move_navigation_cursor(0);
    store.activate_tab("a.md");

    expect(visited_tab_ids(store)).toEqual(["a.md", "b.md", "c.md"]);
    expect(store.navigation_history.index).toBe(0);
  });

  it("truncates forward entries on a new visit after moving back", () => {
    const store = new TabStore();
    open(store, "a.md");
    open(store, "b.md");
    open(store, "c.md");
    store.move_navigation_cursor(0);
    store.activate_tab("a.md");

    open(store, "d.md");

    expect(visited_tab_ids(store)).toEqual(["a.md", "d.md"]);
  });

  it("records the restored active tab", () => {
    const store = new TabStore();
    const tabs: Tab[] = ["a.md", "b.md"].map((path) => ({
      kind: "note",
      id: path,
      note_path: as_note_path(path),
      title: path,
      is_pinned: false,
      is_dirty: false,
      pane: "primary",
    }));

    store.restore_tabs(tabs, "b.md");

    expect(visited_tab_ids(store)).toEqual(["b.md"]);
  });

  it("clears the history on reset", () => {
    const store = new TabStore();
    open(store, "a.md");
    open(store, "b.md");

    store.reset();

    expect(store.navigation_history).toEqual({ entries: [], index: -1 });
  });
});
