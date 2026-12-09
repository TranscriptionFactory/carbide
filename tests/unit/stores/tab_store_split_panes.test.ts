import { describe, expect, it } from "vitest";
import {
  TabStore,
  pane_tab_id,
} from "$lib/features/tab/state/tab_store.svelte";
import type { Pane, Tab } from "$lib/features/tab/types/tab";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import type { NotePath } from "$lib/shared/types/ids";

function np(path: string): NotePath {
  return as_note_path(path);
}

const side = (path: string) => pane_tab_id("secondary", path);

function note(path: string, is_dirty = false): OpenNoteState {
  return {
    meta: {
      id: as_note_path(path),
      path: as_note_path(path),
      name: path,
      title: path,
      blurb: "",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: 0,
      file_type: null,
    },
    markdown: as_markdown_text("draft"),
    buffer_id: path,
    is_dirty,
  };
}

function ids(store: TabStore, pane: Pane): string[] {
  return store.pane_tabs(pane).map((t) => t.id);
}

function split_store(primary: string[], secondary: string[]): TabStore {
  const store = new TabStore();
  for (const path of primary) store.open_tab(np(path), path);
  for (const path of secondary) store.open_tab(np(path), path, "secondary");
  return store;
}

describe("TabStore split panes", () => {
  describe("several tabs per pane", () => {
    it("keeps an active tab per pane", () => {
      const store = split_store(["a.md", "b.md"], ["c.md", "d.md"]);

      expect(ids(store, "primary")).toEqual(["a.md", "b.md"]);
      expect(ids(store, "secondary")).toEqual([side("c.md"), side("d.md")]);
      expect(store.active_tab_id).toBe("b.md");
      expect(store.secondary_active_tab_id).toBe(side("d.md"));
      expect(store.active_pane).toBe("secondary");
      expect(store.focused_tab?.id).toBe(side("d.md"));
    });

    it("activating a tab focuses its pane without touching the other pane", () => {
      const store = split_store(["a.md", "b.md"], ["c.md", "d.md"]);

      store.activate_tab(side("c.md"));
      expect(store.secondary_active_tab_id).toBe(side("c.md"));
      expect(store.active_tab_id).toBe("b.md");

      store.activate_tab("a.md");
      expect(store.active_pane).toBe("primary");
      expect(store.secondary_active_tab_id).toBe(side("c.md"));
    });

    it("lets one note sit in both panes as two tabs", () => {
      const store = split_store(["a.md"], ["a.md"]);

      expect(store.tabs.map((t) => t.id)).toEqual(["a.md", side("a.md")]);
    });

    it("focuses the pane's existing tab instead of duplicating it", () => {
      const store = split_store(["a.md"], ["b.md", "c.md"]);

      const tab = store.open_tab(np("b.md"), "b", "secondary");

      expect(tab.id).toBe(side("b.md"));
      expect(ids(store, "secondary")).toHaveLength(2);
      expect(store.secondary_active_tab_id).toBe(side("b.md"));
    });

    it("opens every non-note kind in the primary pane and focuses it", () => {
      const store = split_store(["a.md"], ["b.md"]);

      const tab = store.open_graph_tab("graph", "Graph");

      expect(tab.pane).toBe("primary");
      expect(store.active_pane).toBe("primary");
      expect(store.active_tab_id).toBe("graph");
    });

    it("refuses focus on an empty secondary pane", () => {
      const store = split_store(["a.md"], []);

      store.set_active_pane("secondary");

      expect(store.active_pane).toBe("primary");
    });
  });

  describe("closing", () => {
    it("picks the successor from the closing tab's own pane", () => {
      const store = split_store(["a.md", "b.md"], ["c.md", "d.md"]);

      store.close_tab(side("d.md"));

      expect(store.secondary_active_tab_id).toBe(side("c.md"));
      expect(store.active_tab_id).toBe("b.md");
    });

    it("closes the split when the last secondary tab closes", () => {
      const store = split_store(["a.md"], ["b.md"]);

      store.close_tab(side("b.md"));

      expect(store.is_split).toBe(false);
      expect(store.secondary_active_tab_id).toBeNull();
      expect(store.active_pane).toBe("primary");
    });

    it("promotes every secondary tab, re-keyed, when the primary pane empties", () => {
      const store = split_store(["a.md"], ["b.md", "c.md"]);
      store.activate_tab(side("b.md"));
      store.set_cached_note(side("b.md"), note("b.md", true));

      store.close_tab("a.md");

      expect(ids(store, "primary")).toEqual(["b.md", "c.md"]);
      expect(store.is_split).toBe(false);
      expect(store.active_tab_id).toBe("b.md");
      expect(store.get_cached_note("b.md")?.is_dirty).toBe(true);
      expect(store.get_cached_note(side("b.md"))).toBeNull();
    });

    it("scopes close-others and close-to-the-right to the tab's pane", () => {
      const store = split_store(["a.md", "b.md"], ["c.md", "d.md", "e.md"]);

      store.close_tabs_to_right(side("d.md"));
      expect(ids(store, "secondary")).toEqual([side("c.md"), side("d.md")]);

      store.close_other_tabs(side("c.md"));
      expect(ids(store, "secondary")).toEqual([side("c.md")]);
      expect(ids(store, "primary")).toEqual(["a.md", "b.md"]);
    });

    it("keeps a conflict while the other pane still shows the note", () => {
      const store = split_store(["a.md"], ["a.md"]);
      store.mark_conflict(np("a.md"));

      store.close_tab(side("a.md"));

      expect(store.has_conflict(np("a.md"))).toBe(true);
    });
  });

  describe("ordering", () => {
    it("pins and reorders within the tab's pane only", () => {
      const store = split_store(["a.md", "b.md"], ["c.md", "d.md"]);

      store.pin_tab(side("d.md"));
      expect(ids(store, "secondary")).toEqual([side("d.md"), side("c.md")]);
      expect(ids(store, "primary")).toEqual(["a.md", "b.md"]);

      store.move_tab_left("b.md");
      expect(ids(store, "primary")).toEqual(["b.md", "a.md"]);
    });

    it("never reorders across panes", () => {
      const store = split_store(["a.md"], ["b.md"]);

      store.reorder_tab("a.md", side("b.md"));

      expect(store.tabs.map((t) => t.id)).toEqual(["a.md", side("b.md")]);
    });
  });

  describe("move_tab_to_pane", () => {
    it("moves a note tab before the drop target and re-keys its state", () => {
      const store = split_store(["a.md", "b.md"], ["c.md", "d.md"]);
      store.set_cached_note("b.md", note("b.md", true));
      store.set_snapshot("b.md", {
        scroll_fraction: 0.5,
        cursor: null,
        cursor_offset: 3,
        markdown_cursor_offset: 3,
      });

      store.move_tab_to_pane("b.md", "secondary", side("d.md"));

      expect(ids(store, "primary")).toEqual(["a.md"]);
      expect(ids(store, "secondary")).toEqual([
        side("c.md"),
        side("b.md"),
        side("d.md"),
      ]);
      expect(store.active_tab_id).toBe("a.md");
      expect(store.secondary_active_tab_id).toBe(side("b.md"));
      expect(store.get_cached_note(side("b.md"))?.is_dirty).toBe(true);
      expect(store.get_snapshot(side("b.md"))?.cursor_offset).toBe(3);
    });

    it("keeps a moved unpinned tab after the target pane's pinned tabs", () => {
      const store = split_store(["a.md", "b.md"], ["c.md", "d.md"]);
      store.pin_tab(side("d.md"));

      store.move_tab_to_pane("a.md", "secondary", side("d.md"));

      expect(ids(store, "secondary")).toEqual([
        side("d.md"),
        side("c.md"),
        side("a.md"),
      ]);
    });

    it("merges into the target pane's tab when it already shows the note", () => {
      const store = split_store(["a.md", "b.md"], ["b.md"]);
      store.open_tab(np("c.md"), "c", "secondary");
      store.set_dirty("b.md", true);
      store.set_cached_note("b.md", note("b.md", true));

      store.move_tab_to_pane("b.md", "secondary");

      expect(ids(store, "primary")).toEqual(["a.md"]);
      expect(ids(store, "secondary")).toEqual([side("b.md"), side("c.md")]);
      const merged = store.find_tab_in_pane("secondary", np("b.md"));
      expect(merged?.is_dirty).toBe(true);
      expect(store.get_cached_note(side("b.md"))?.is_dirty).toBe(true);
      expect(store.secondary_active_tab_id).toBe(side("b.md"));
    });

    it("refuses non-note tabs", () => {
      const store = split_store(["a.md"], ["b.md"]);
      store.open_settings_tab("settings", "Settings");

      expect(store.move_tab_to_pane("settings", "secondary")).toBeNull();
      expect(store.find_tab_in_pane("primary", np("a.md"))).not.toBeNull();
      expect(ids(store, "primary")).toContain("settings");
    });

    it("moving the primary pane's only tab leaves it in the primary pane", () => {
      const store = split_store(["a.md"], ["b.md"]);

      const moved = store.move_tab_to_pane("a.md", "secondary");

      expect(store.is_split).toBe(false);
      expect(ids(store, "primary")).toEqual(["b.md", "a.md"]);
      expect(moved?.id).toBe("a.md");
    });
  });

  describe("join_panes", () => {
    it("leaves one primary tab, with its unsaved state, for a note open in both", () => {
      const store = split_store(["a.md", "b.md"], ["b.md", "c.md"]);
      store.activate_tab("a.md");
      store.set_dirty(side("b.md"), true);
      store.set_cached_note(side("b.md"), note("b.md", true));

      store.join_panes();

      expect(ids(store, "primary")).toEqual(["a.md", "b.md", "c.md"]);
      expect(store.is_split).toBe(false);
      expect(store.active_tab_id).toBe("a.md");
      expect(store.find_tab_in_pane("primary", np("b.md"))?.is_dirty).toBe(
        true,
      );
      expect(store.get_cached_note("b.md")?.is_dirty).toBe(true);
    });
  });

  describe("renames and removal", () => {
    it("re-keys both tabs of a note open in both panes on rename", () => {
      const store = split_store(["a.md"], ["a.md"]);
      store.set_cached_note(side("a.md"), note("a.md"));

      store.update_tab_path(np("a.md"), np("z.md"));

      expect(store.tabs.map((t) => t.id)).toEqual(["z.md", side("z.md")]);
      expect(store.secondary_active_tab_id).toBe(side("z.md"));
      expect(store.active_tab_id).toBe("z.md");
      expect(store.get_cached_note(side("z.md"))?.meta.path).toBe("z.md");
      expect(store.get_cached_note(side("z.md"))?.meta.id).toBe("z.md");
    });

    it("re-keys both tabs on a folder move", () => {
      const store = split_store(["docs/a.md"], ["docs/a.md"]);

      store.update_tab_path_prefix("docs/", "notes/");

      expect(store.tabs.map((t) => t.id)).toEqual([
        "notes/a.md",
        side("notes/a.md"),
      ]);
    });

    it("removes the note from both panes on delete and unsplits", () => {
      const store = split_store(["a.md", "b.md"], ["a.md"]);

      store.remove_tab_by_path(np("a.md"));

      expect(store.tabs.map((t) => t.id)).toEqual(["b.md"]);
      expect(store.is_split).toBe(false);
    });
  });

  describe("eviction", () => {
    it("never evicts either pane's active tab, so the split never empties", () => {
      const store = split_store(["a.md"], ["b.md"]);

      expect(store.find_evictable_tab()).toBeNull();
    });

    it("counts tabs across both panes and evicts an inactive one", () => {
      const store = split_store(["a.md", "b.md"], ["c.md"]);

      expect(store.find_evictable_tab()?.id).toBe("a.md");
    });
  });

  describe("restore_tabs", () => {
    function tab(path: string, pane: Pane): Tab {
      return {
        kind: "note",
        id: pane_tab_id(pane, path),
        note_path: np(path),
        title: path,
        is_pinned: false,
        is_dirty: false,
        pane,
      };
    }

    it("restores each pane's order and active tab", () => {
      const store = new TabStore();

      store.restore_tabs(
        [
          tab("a.md", "primary"),
          tab("c.md", "secondary"),
          tab("b.md", "primary"),
          tab("d.md", "secondary"),
        ],
        "b.md",
        side("c.md"),
      );

      expect(ids(store, "primary")).toEqual(["a.md", "b.md"]);
      expect(ids(store, "secondary")).toEqual([side("c.md"), side("d.md")]);
      expect(store.active_tab_id).toBe("b.md");
      expect(store.secondary_active_tab_id).toBe(side("c.md"));
    });

    it("defaults the secondary active tab to its first tab", () => {
      const store = new TabStore();

      store.restore_tabs(
        [tab("a.md", "primary"), tab("b.md", "secondary")],
        "a.md",
      );

      expect(store.secondary_active_tab_id).toBe(side("b.md"));
    });

    it("promotes a secondary-only layout to the primary pane", () => {
      const store = new TabStore();

      store.restore_tabs([tab("b.md", "secondary")], null, side("b.md"));

      expect(ids(store, "primary")).toEqual(["b.md"]);
      expect(store.is_split).toBe(false);
      expect(store.active_tab_id).toBe("b.md");
    });

    it("moves a non-note tab persisted in the secondary pane to the primary pane", () => {
      const store = new TabStore();

      store.restore_tabs(
        [
          tab("a.md", "primary"),
          {
            kind: "settings",
            id: "settings",
            title: "Settings",
            is_pinned: false,
            is_dirty: false,
            pane: "secondary",
          },
        ],
        "a.md",
      );

      expect(store.is_split).toBe(false);
      expect(ids(store, "primary")).toEqual(["a.md", "settings"]);
    });
  });
});
