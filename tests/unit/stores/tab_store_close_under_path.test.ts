import { describe, expect, it } from "vitest";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { as_note_path } from "$lib/shared/types/ids";

function open_tabs(store: TabStore, paths: string[]) {
  for (const path of paths) {
    store.open_tab(as_note_path(path), path);
  }
}

describe("TabStore.close_tabs_under_path", () => {
  it("closes the tab at the path and every tab below it, but no sibling that shares the prefix", () => {
    const store = new TabStore();
    open_tabs(store, ["docs/a.md", "docs2/b.md", "docs/deep/c.md", "docs.md"]);
    store.open_document_tab("docs/figure.pdf", "figure.pdf", "pdf");

    const snapshot = store.close_tabs_under_path("docs");

    expect(store.tabs.map((tab) => tab.id)).toEqual(["docs2/b.md", "docs.md"]);
    expect(snapshot?.tabs).toHaveLength(5);
  });

  it("records only the surviving successor in navigation history, not tabs closed in the same sweep", () => {
    const store = new TabStore();
    open_tabs(store, ["keep.md", "docs/a.md", "docs/b.md", "docs/c.md"]);
    store.activate_tab("docs/a.md");
    const before = store.navigation_history.entries.map((e) => e.tab_id);

    store.close_tabs_under_path("docs");

    expect(store.active_tab_id).toBe("keep.md");
    expect(store.navigation_history.entries.map((e) => e.tab_id)).toEqual([
      ...before,
      "keep.md",
    ]);
  });

  it("returns null and changes nothing when no tab is under the path", () => {
    const store = new TabStore();
    open_tabs(store, ["a.md", "b.md"]);

    expect(store.close_tabs_under_path("docs")).toBeNull();
    expect(store.tabs.map((tab) => tab.id)).toEqual(["a.md", "b.md"]);
    expect(store.active_tab_id).toBe("b.md");
  });
});

describe("TabStore.restore_closed_tabs", () => {
  it("puts closed tabs back in their positions with the previous active tab", () => {
    const store = new TabStore();
    open_tabs(store, ["docs/a.md", "keep.md", "docs/b.md"]);
    store.set_dirty("docs/b.md", true);
    const snapshot = store.close_tabs_under_path("docs");
    if (!snapshot) throw new Error("expected a snapshot");

    expect(store.restore_closed_tabs(snapshot)).toBe(true);

    expect(store.tabs.map((tab) => tab.id)).toEqual([
      "docs/a.md",
      "keep.md",
      "docs/b.md",
    ]);
    expect(store.active_tab_id).toBe("docs/b.md");
    expect(store.tabs.every((tab) => !tab.is_dirty)).toBe(true);
  });

  it.each([
    [
      "opened another tab",
      (store: TabStore) => {
        open_tabs(store, ["new.md"]);
      },
    ],
    ["closed a tab", (store: TabStore) => store.close_tab("keep.md")],
    [
      "switched tabs",
      (store: TabStore) => {
        store.activate_tab("keep.md");
      },
    ],
  ])("refuses once the user %s", (_label, change) => {
    const store = new TabStore();
    open_tabs(store, ["keep.md", "docs/a.md", "other.md"]);
    const snapshot = store.close_tabs_under_path("docs");
    if (!snapshot) throw new Error("expected a snapshot");
    change(store);
    const tabs_before = store.tabs.map((tab) => tab.id);

    expect(store.restore_closed_tabs(snapshot)).toBe(false);
    expect(store.tabs.map((tab) => tab.id)).toEqual(tabs_before);
  });
});
