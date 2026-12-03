/**
 * @vitest-environment jsdom
 */
import { describe, expect, it, vi } from "vitest";
import {
  resolve_tab_dirty_sync,
  create_tab_dirty_sync_reactor,
} from "$lib/reactors/tab_dirty_sync.reactor.svelte";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import type { Tab } from "$lib/features/tab";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { create_secondary_editor_manager } from "../helpers/secondary_editor_manager_fixture";
import { flush_effects } from "../helpers/tauri_event_mock";

function mock_open_note(path: string): OpenNoteState {
  return {
    meta: {
      id: as_note_path(path),
      path: as_note_path(path),
      name: path.replace(".md", ""),
      title: path.replace(".md", ""),
      blurb: "",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: 0,
      file_type: null,
    },
    markdown: as_markdown_text(""),
    buffer_id: path,
    is_dirty: false,
  };
}

function mock_tab(path: string): Tab {
  return {
    kind: "note",
    id: path,
    note_path: as_note_path(path),
    title: path,
    is_pinned: false,
    is_dirty: false,
    pane: "primary",
  };
}

describe("tab_dirty_sync.reactor", () => {
  describe("resolve_tab_dirty_sync", () => {
    it("returns tab id and dirty state when note path matches active tab", () => {
      const open_note = mock_open_note("docs/a.md");
      open_note.is_dirty = true;
      const active_tab = mock_tab("docs/a.md");

      expect(resolve_tab_dirty_sync(open_note, active_tab)).toEqual({
        tab_id: "docs/a.md",
        is_dirty: true,
      });
    });

    it("returns null when open note path differs from active tab path", () => {
      const open_note = mock_open_note("docs/b.md");
      const active_tab = mock_tab("docs/a.md");

      expect(resolve_tab_dirty_sync(open_note, active_tab)).toBeNull();
    });

    it("returns null when either input is missing", () => {
      const open_note = mock_open_note("docs/a.md");
      const active_tab = mock_tab("docs/a.md");

      expect(resolve_tab_dirty_sync(null, active_tab)).toBeNull();
      expect(resolve_tab_dirty_sync(open_note, null)).toBeNull();
    });

    it("forces drafts to stay dirty", () => {
      const open_note = mock_open_note("draft:1:Untitled-1");
      open_note.meta.name = "Untitled-1";
      open_note.meta.title = "Untitled-1";
      open_note.is_dirty = false;
      const active_tab = mock_tab("draft:1:Untitled-1");

      expect(resolve_tab_dirty_sync(open_note, active_tab)).toEqual({
        tab_id: "draft:1:Untitled-1",
        is_dirty: true,
      });
    });
  });

  it("returns a cleanup function", () => {
    const unmount = create_tab_dirty_sync_reactor(
      {
        open_note: null,
      } as never,
      {
        active_tab: null,
      } as never,
      {
        sync_dirty_state: vi.fn(),
      } as never,
      { get_open_note: () => null } as never,
    );

    expect(typeof unmount).toBe("function");
    unmount();
  });

  describe("split view", () => {
    async function setup_split(primary_path: string, secondary_path: string) {
      const editor_store = new EditorStore();
      const tab_store = new TabStore();
      const manager = create_secondary_editor_manager(tab_store);
      const tab_service = {
        sync_dirty_state: (tab_id: string, is_dirty: boolean) => {
          tab_store.set_dirty(tab_id, is_dirty);
        },
      };
      tab_store.open_tab(as_note_path(primary_path), primary_path);
      if (secondary_path !== primary_path) {
        tab_store.open_tab(as_note_path(secondary_path), secondary_path);
      }
      tab_store.open_to_side(secondary_path);
      editor_store.set_open_note(mock_open_note(primary_path));
      const unmount = create_tab_dirty_sync_reactor(
        editor_store,
        tab_store,
        tab_service as never,
        manager,
      );
      await manager.mount(
        mock_open_note(secondary_path),
        document.createElement("div"),
      );
      await flush_effects();
      const secondary_store = manager.get_editor_store();
      if (!secondary_store) throw new Error("secondary editor did not mount");
      return { editor_store, tab_store, secondary_store, unmount };
    }

    it("marks the secondary tab dirty when its editor has unsaved edits", async () => {
      const t = await setup_split("a.md", "b.md");

      t.secondary_store.set_dirty(as_note_path("b.md"), true);
      await flush_effects();

      expect(t.tab_store.secondary_tab?.is_dirty).toBe(true);
      t.unmount();
    });

    it("clears the secondary tab's dirty flag after the edit is saved", async () => {
      const t = await setup_split("a.md", "b.md");
      t.secondary_store.set_dirty(as_note_path("b.md"), true);
      await flush_effects();

      t.secondary_store.mark_clean(as_note_path("b.md"), 1);
      await flush_effects();

      expect(t.tab_store.secondary_tab?.is_dirty).toBe(false);
      t.unmount();
    });

    it("keeps the primary editor's clean state off a secondary tab showing the same note", async () => {
      const t = await setup_split("a.md", "a.md");

      t.secondary_store.set_dirty(as_note_path("a.md"), true);
      await flush_effects();

      expect(t.tab_store.active_tab?.pane).toBe("secondary");
      expect(t.tab_store.secondary_tab?.is_dirty).toBe(true);
      t.unmount();
    });

    it("keeps a secondary tab dirty while the primary editor's copy of its note has unsaved edits", async () => {
      const t = await setup_split("a.md", "a.md");

      t.editor_store.set_dirty(as_note_path("a.md"), true);
      await flush_effects();

      expect(t.tab_store.secondary_tab?.is_dirty).toBe(true);
      t.unmount();
    });
  });
});
