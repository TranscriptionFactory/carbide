import { describe, expect, it, vi } from "vitest";
import { TabService } from "$lib/features/tab/application/tab_service";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import {
  TabStore,
  pane_tab_id,
} from "$lib/features/tab/state/tab_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { as_note_path, as_vault_id } from "$lib/shared/types/ids";
import type { CursorInfo } from "$lib/shared/types/editor";
import type { PersistedTabState } from "$lib/features/tab";
import { create_test_vault } from "../helpers/test_fixtures";

function side(path: string): string {
  return pane_tab_id("secondary", path);
}

function note_meta(path: string) {
  return {
    id: as_note_path(path),
    path: as_note_path(path),
    name: path,
    title: path,
    blurb: "",
    mtime_ms: 0,
    ctime_ms: 0,
    size_bytes: 0,
    file_type: null,
  };
}

function create_setup() {
  const vault_settings_port = {
    get_vault_setting: vi.fn().mockResolvedValue(null),
    set_vault_setting: vi.fn().mockResolvedValue(undefined),
    get_local_setting: vi.fn().mockResolvedValue(null),
    set_local_setting: vi.fn().mockResolvedValue(undefined),
  };
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault({ id: as_vault_id("vault-a") }));
  const tab_store = new TabStore();
  const notes_store = new NotesStore();
  const note_service = {
    open_note: vi.fn().mockResolvedValue({ status: "opened" }),
    read_note: vi.fn(),
  };
  const service = new TabService(
    vault_settings_port as never,
    vault_store,
    tab_store,
    note_service as never,
  );

  return {
    service,
    vault_settings_port,
    vault_store,
    tab_store,
    notes_store,
    note_service,
  };
}

describe("TabService", () => {
  describe("save_tabs", () => {
    it("persists tabs with note paths and pin state", async () => {
      const { service, vault_settings_port, tab_store, notes_store } =
        create_setup();

      const alpha = as_note_path("docs/alpha.md");
      const beta = as_note_path("docs/beta.md");
      notes_store.set_notes([
        {
          id: alpha,
          path: alpha,
          name: "alpha",
          title: "alpha",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
        {
          id: beta,
          path: beta,
          name: "beta",
          title: "beta",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
      ]);

      tab_store.open_tab(alpha, "alpha");
      tab_store.open_tab(beta, "beta");
      tab_store.pin_tab(beta);

      await service.save_tabs();

      expect(vault_settings_port.set_local_setting).toHaveBeenCalledWith(
        as_vault_id("vault-a"),
        "open_tabs",
        {
          active_pane: "primary",
          split_direction: "horizontal",
          tabs: [
            { kind: "note", note_path: beta, is_pinned: true, cursor: null },
            { kind: "note", note_path: alpha, is_pinned: false, cursor: null },
          ],
          active_tab_path: beta,
          secondary_active_tab_path: null,
        },
      );
    });

    it("includes cursor from editor snapshots in persisted state", async () => {
      const { service, vault_settings_port, tab_store, notes_store } =
        create_setup();

      const alpha = as_note_path("docs/alpha.md");
      const beta = as_note_path("docs/beta.md");
      notes_store.set_notes([
        {
          id: alpha,
          path: alpha,
          name: "alpha",
          title: "alpha",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
        {
          id: beta,
          path: beta,
          name: "beta",
          title: "beta",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
      ]);

      tab_store.open_tab(alpha, "alpha");
      tab_store.open_tab(beta, "beta");

      const alpha_cursor: CursorInfo = {
        line: 2,
        column: 3,
        total_lines: 20,
        total_words: 0,
      };
      const beta_cursor: CursorInfo = {
        line: 9,
        column: 1,
        total_lines: 20,
        total_words: 0,
      };
      tab_store.set_snapshot(alpha, {
        scroll_fraction: 0,
        cursor: alpha_cursor,
        cursor_offset: 0,
        markdown_cursor_offset: 0,
      });
      tab_store.set_snapshot(beta, {
        scroll_fraction: 0,
        cursor: beta_cursor,
        cursor_offset: 0,
        markdown_cursor_offset: 0,
      });

      await service.save_tabs();

      expect(vault_settings_port.set_local_setting).toHaveBeenCalledWith(
        as_vault_id("vault-a"),
        "open_tabs",
        {
          active_pane: "primary",
          split_direction: "horizontal",
          tabs: [
            {
              kind: "note",
              note_path: alpha,
              is_pinned: false,
              cursor: alpha_cursor,
            },
            {
              kind: "note",
              note_path: beta,
              is_pinned: false,
              cursor: beta_cursor,
            },
          ],
          active_tab_path: beta,
          secondary_active_tab_path: null,
        },
      );
    });

    it("excludes the drafts, and keeps a note of a folder that is not loaded", async () => {
      const { service, vault_settings_port, tab_store, notes_store } =
        create_setup();

      const known = as_note_path("docs/known.md");
      const not_loaded = as_note_path("closed/other.md");
      const draft = as_note_path("draft:1:Untitled-1");
      notes_store.set_notes([
        {
          id: known,
          path: known,
          name: "known",
          title: "known",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
      ]);

      tab_store.open_tab(known, "known");
      tab_store.open_tab(not_loaded, "other");
      tab_store.open_tab(draft, "Untitled-1");

      await service.save_tabs();

      expect(vault_settings_port.set_local_setting).toHaveBeenCalledWith(
        as_vault_id("vault-a"),
        "open_tabs",
        {
          active_pane: "primary",
          split_direction: "horizontal",
          tabs: [
            { kind: "note", note_path: known, is_pinned: false, cursor: null },
            {
              kind: "note",
              note_path: not_loaded,
              is_pinned: false,
              cursor: null,
            },
          ],
          active_tab_path: null,
          secondary_active_tab_path: null,
        },
      );
    });

    it("keeps a restored tab after its closed folder moves", async () => {
      const { service, tab_store } = create_setup();
      await service.restore_tabs({
        tabs: [
          {
            kind: "note",
            note_path: "docs/a.md",
            is_pinned: false,
            cursor: null,
          },
        ],
        active_tab_path: "docs/a.md",
      } as unknown as PersistedTabState);

      tab_store.update_tab_path_prefix("docs/", "archive/docs/");

      const state = service.capture_tabs();
      expect(state.active_tab_path).toBe("archive/docs/a.md");
      expect(state.tabs).toMatchObject([{ note_path: "archive/docs/a.md" }]);
    });

    it("persists active tab path", async () => {
      const { service, vault_settings_port, tab_store, notes_store } =
        create_setup();

      const alpha = as_note_path("docs/alpha.md");
      const beta = as_note_path("docs/beta.md");
      notes_store.set_notes([
        {
          id: alpha,
          path: alpha,
          name: "alpha",
          title: "alpha",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
        {
          id: beta,
          path: beta,
          name: "beta",
          title: "beta",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
      ]);

      tab_store.open_tab(alpha, "alpha");
      tab_store.open_tab(beta, "beta");
      tab_store.activate_tab(alpha);

      await service.save_tabs();

      expect(vault_settings_port.set_local_setting).toHaveBeenCalledWith(
        as_vault_id("vault-a"),
        "open_tabs",
        {
          active_pane: "primary",
          split_direction: "horizontal",
          tabs: [
            { kind: "note", note_path: alpha, is_pinned: false, cursor: null },
            { kind: "note", note_path: beta, is_pinned: false, cursor: null },
          ],
          active_tab_path: alpha,
          secondary_active_tab_path: null,
        },
      );
    });
  });

  describe("restore_tabs", () => {
    it("creates tab objects from persisted state", async () => {
      const { service, tab_store } = create_setup();

      const persisted: PersistedTabState = {
        tabs: [
          {
            kind: "note",
            note_path: as_note_path("docs/alpha.md"),
            is_pinned: false,
            cursor: null,
          },
          {
            kind: "note",
            note_path: as_note_path("docs/beta.md"),
            is_pinned: true,
            cursor: null,
          },
        ],
        active_tab_path: as_note_path("docs/alpha.md"),
      };

      await service.restore_tabs(persisted);

      expect(tab_store.tabs).toEqual([
        {
          kind: "note",
          id: as_note_path("docs/alpha.md"),
          note_path: as_note_path("docs/alpha.md"),
          title: "alpha",
          is_pinned: false,
          is_dirty: false,
          pane: "primary",
        },
        {
          kind: "note",
          id: as_note_path("docs/beta.md"),
          note_path: as_note_path("docs/beta.md"),
          title: "beta",
          is_pinned: true,
          is_dirty: false,
          pane: "primary",
        },
      ]);
      expect(tab_store.active_tab_id).toBe(as_note_path("docs/alpha.md"));
    });

    it("restores cursor from persisted data to editor snapshots", async () => {
      const { service, tab_store } = create_setup();

      const alpha_cursor: CursorInfo = {
        line: 5,
        column: 10,
        total_lines: 40,
        total_words: 0,
      };
      const persisted: PersistedTabState = {
        tabs: [
          {
            kind: "note",
            note_path: as_note_path("docs/alpha.md"),
            is_pinned: false,
            cursor: alpha_cursor,
          },
          {
            kind: "note",
            note_path: as_note_path("docs/beta.md"),
            is_pinned: false,
            cursor: null,
          },
        ],
        active_tab_path: as_note_path("docs/alpha.md"),
      };

      await service.restore_tabs(persisted);

      expect(tab_store.get_snapshot(as_note_path("docs/alpha.md"))).toEqual({
        scroll_fraction: 0,
        cursor: alpha_cursor,
        cursor_offset: 0,
        markdown_cursor_offset: 0,
      });
      expect(tab_store.get_snapshot(as_note_path("docs/beta.md"))).toBeNull();
    });

    it("opens active note on restore", async () => {
      const { service, note_service } = create_setup();

      const persisted: PersistedTabState = {
        tabs: [
          {
            kind: "note",
            note_path: as_note_path("docs/alpha.md"),
            is_pinned: false,
            cursor: null,
          },
        ],
        active_tab_path: as_note_path("docs/alpha.md"),
      };

      await service.restore_tabs(persisted);

      expect(note_service.open_note).toHaveBeenCalledWith(
        as_note_path("docs/alpha.md"),
        false,
      );
    });

    it("handles empty persisted state", async () => {
      const { service, tab_store, note_service } = create_setup();

      await service.restore_tabs({
        tabs: [],
        active_tab_path: null,
      });

      expect(tab_store.tabs).toEqual([]);
      expect(tab_store.active_tab_id).toBeNull();
      expect(note_service.open_note).not.toHaveBeenCalled();
    });
  });

  describe("round-trip persistence: mixed note and document tabs", () => {
    it("saves and restores note and document tabs", async () => {
      const { service, vault_settings_port, tab_store, notes_store } =
        create_setup();

      const alpha = as_note_path("docs/alpha.md");
      notes_store.set_notes([
        {
          id: alpha,
          path: alpha,
          name: "alpha",
          title: "alpha",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
      ]);

      tab_store.open_tab(alpha, "alpha");
      tab_store.open_document_tab("/reports/q1.pdf", "q1.pdf", "pdf");

      await service.save_tabs();

      const saved_call = vault_settings_port.set_local_setting.mock.calls[0];
      const saved_state = saved_call?.[2] as PersistedTabState;

      expect(saved_state.tabs).toHaveLength(2);
      expect(saved_state.tabs[0]).toMatchObject({
        kind: "note",
        note_path: alpha,
      });
      expect(saved_state.tabs[1]).toMatchObject({
        kind: "document",
        file_path: "/reports/q1.pdf",
        file_type: "pdf",
      });

      const new_tab_store = new TabStore();
      const restore_vault_store = new VaultStore();
      restore_vault_store.set_vault(
        create_test_vault({ id: as_vault_id("vault-a") }),
      );
      const restore_service = new TabService(
        vault_settings_port as never,
        restore_vault_store,
        new_tab_store,
        { open_note: vi.fn().mockResolvedValue({ status: "opened" }) } as never,
      );

      await restore_service.restore_tabs(saved_state);

      expect(new_tab_store.tabs).toHaveLength(2);
      const note_tab = new_tab_store.tabs.find((t) => t.kind === "note");
      const doc_tab = new_tab_store.tabs.find((t) => t.kind === "document");
      expect(note_tab?.kind === "note" && note_tab.note_path).toBe(alpha);
      expect(doc_tab?.kind === "document" && doc_tab.file_path).toBe(
        "/reports/q1.pdf",
      );
      expect(doc_tab?.is_dirty).toBe(false);
    });
  });

  describe("sync_dirty_state", () => {
    it("delegates to tab_store.set_dirty", () => {
      const { service, tab_store } = create_setup();
      const alpha = as_note_path("docs/alpha.md");
      tab_store.open_tab(alpha, "alpha");

      service.sync_dirty_state(alpha, true);

      expect(tab_store.find_tab_by_path(alpha)?.is_dirty).toBe(true);
    });

    it("clears conflict when a tab becomes clean", () => {
      const { service, tab_store } = create_setup();
      const alpha = as_note_path("docs/alpha.md");
      tab_store.open_tab(alpha, "alpha");
      tab_store.set_dirty(alpha, true);
      tab_store.mark_conflict(alpha);

      service.sync_dirty_state(alpha, false);

      expect(tab_store.has_conflict(alpha)).toBe(false);
    });
  });

  describe("conflict state", () => {
    it("marks and clears conflict through the service", () => {
      const { service, tab_store } = create_setup();
      const alpha = as_note_path("docs/alpha.md");

      service.mark_conflict(alpha);
      expect(tab_store.has_conflict(alpha)).toBe(true);
      expect(service.has_conflict(alpha)).toBe(true);

      service.clear_conflict(alpha);
      expect(tab_store.has_conflict(alpha)).toBe(false);
      expect(service.has_conflict(alpha)).toBe(false);
    });
  });

  describe("split direction persistence", () => {
    it("round-trips split_direction through save and restore", async () => {
      const { service, vault_settings_port, tab_store, notes_store } =
        create_setup();

      const alpha = as_note_path("docs/alpha.md");
      notes_store.set_notes([
        {
          id: alpha,
          path: alpha,
          name: "alpha",
          title: "alpha",
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
      ]);
      tab_store.open_tab(alpha, "alpha");
      tab_store.toggle_split_direction();
      expect(tab_store.split_direction).toBe("vertical");

      await service.save_tabs();

      const saved_call = vault_settings_port.set_local_setting.mock.calls[0];
      const saved_state = saved_call?.[2] as PersistedTabState;
      expect(saved_state.split_direction).toBe("vertical");

      const new_tab_store = new TabStore();
      const restore_vault_store = new VaultStore();
      restore_vault_store.set_vault(
        create_test_vault({ id: as_vault_id("vault-a") }),
      );
      const restore_service = new TabService(
        vault_settings_port as never,
        restore_vault_store,
        new_tab_store,
        { open_note: vi.fn().mockResolvedValue({ status: "opened" }) } as never,
      );

      await restore_service.restore_tabs(saved_state);

      expect(new_tab_store.split_direction).toBe("vertical");
    });

    it("defaults to horizontal when persisted state predates split_direction", async () => {
      const { service, tab_store } = create_setup();

      await service.restore_tabs({
        tabs: [
          {
            kind: "note",
            note_path: as_note_path("docs/alpha.md"),
            is_pinned: false,
            cursor: null,
          },
        ],
        active_tab_path: null,
      });

      expect(tab_store.split_direction).toBe("horizontal");
    });
  });

  describe("load_secondary_note", () => {
    function mock_note_doc(path: string) {
      return {
        meta: {
          id: as_note_path(path),
          path: as_note_path(path),
          name: path,
          title: path.replace(".md", ""),
          blurb: "",
          mtime_ms: 0,
          ctime_ms: 0,
          size_bytes: 0,
          file_type: null,
        },
        markdown: "# hello",
      };
    }

    it("loads the secondary note into the tab cache", async () => {
      const { service, tab_store, note_service } = create_setup();
      const alpha = as_note_path("docs/alpha.md");
      tab_store.open_tab(as_note_path("docs/main.md"), "main");
      tab_store.open_tab(alpha, "alpha", "secondary");
      note_service.read_note.mockResolvedValueOnce(mock_note_doc(alpha));

      await service.load_secondary_note();

      expect(note_service.read_note).toHaveBeenCalledWith(
        as_vault_id("vault-a"),
        alpha,
      );
      const cached = tab_store.get_cached_note(side(alpha));
      expect(cached?.markdown).toBe("# hello");
      expect(cached?.is_dirty).toBe(false);
    });

    it("skips loading when the secondary note is already cached", async () => {
      const { service, tab_store, note_service } = create_setup();
      const alpha = as_note_path("docs/alpha.md");
      tab_store.open_tab(as_note_path("docs/main.md"), "main");
      tab_store.open_tab(alpha, "alpha", "secondary");
      tab_store.set_cached_note(side(alpha), {
        ...mock_note_doc(alpha),
        buffer_id: alpha,
        is_dirty: true,
      } as never);

      await service.load_secondary_note();

      expect(note_service.read_note).not.toHaveBeenCalled();
      expect(tab_store.get_cached_note(side(alpha))?.is_dirty).toBe(true);
    });

    it("does nothing without a secondary note tab", async () => {
      const { service, tab_store, note_service } = create_setup();
      tab_store.open_tab(as_note_path("docs/alpha.md"), "alpha");

      await service.load_secondary_note();

      expect(note_service.read_note).not.toHaveBeenCalled();
    });

    it("closes an unreadable secondary tab, unsplitting when it was the last", async () => {
      const { service, tab_store, note_service } = create_setup();
      const alpha = as_note_path("docs/alpha.md");
      tab_store.open_tab(as_note_path("docs/main.md"), "main");
      tab_store.open_tab(alpha, "alpha", "secondary");
      note_service.read_note.mockRejectedValueOnce(new Error("not found"));

      await service.load_secondary_note();

      expect(tab_store.is_split).toBe(false);
      expect(tab_store.tabs.map((tab) => tab.id)).toEqual(["docs/main.md"]);
    });
  });

  it("reports why the secondary note did not load", async () => {
    const { service, tab_store, note_service } = create_setup();
    const report = as_note_path("report.docx");
    const refusal = new Error(
      'cannot read "report.docx": the file is not text',
    );
    tab_store.open_tab(as_note_path("docs/main.md"), "main");
    tab_store.open_tab(report, "report.docx", "secondary");
    note_service.read_note.mockRejectedValueOnce(refusal);

    expect(await service.load_secondary_note()).toEqual({
      note_path: report,
      error: refusal,
    });
  });

  describe("load_tabs", () => {
    it("reads persisted tab state from vault settings", async () => {
      const { service, vault_settings_port } = create_setup();

      const persisted: PersistedTabState = {
        tabs: [
          {
            kind: "note",
            note_path: as_note_path("docs/alpha.md"),
            is_pinned: true,
            cursor: { line: 1, column: 1, total_lines: 1, total_words: 0 },
          },
        ],
        active_tab_path: as_note_path("docs/alpha.md"),
      };
      vault_settings_port.get_local_setting.mockResolvedValueOnce(persisted);

      const result = await service.load_tabs();

      expect(vault_settings_port.get_local_setting).toHaveBeenCalledWith(
        as_vault_id("vault-a"),
        "open_tabs",
      );
      expect(result).toEqual(persisted);
    });

    it("returns null when no persisted state", async () => {
      const { service, vault_settings_port } = create_setup();
      vault_settings_port.get_local_setting.mockResolvedValueOnce(null);

      const result = await service.load_tabs();

      expect(result).toBeNull();
    });
  });

  describe("split panes", () => {
    const a = as_note_path("a.md");
    const b = as_note_path("b.md");
    const c = as_note_path("c.md");

    it("persists each pane's tabs and active tab and restores them", async () => {
      const first = create_setup();
      first.notes_store.set_notes([a, b, c].map(note_meta));
      first.tab_store.open_tab(a, "a");
      first.tab_store.open_tab(b, "b", "secondary");
      first.tab_store.open_tab(c, "c", "secondary");
      first.tab_store.activate_tab(side(b));
      await first.service.save_tabs();
      const persisted = first.vault_settings_port.set_local_setting.mock
        .calls[0]?.[2] as PersistedTabState;

      expect(persisted.secondary_active_tab_path).toBe(b);
      expect(persisted.active_pane).toBe("secondary");

      const second = create_setup();
      await second.service.restore_tabs(persisted);

      expect(second.tab_store.pane_tabs("primary").map((t) => t.id)).toEqual([
        a,
      ]);
      expect(second.tab_store.pane_tabs("secondary").map((t) => t.id)).toEqual([
        side(b),
        side(c),
      ]);
      expect(second.tab_store.secondary_active_tab_id).toBe(side(b));
      expect(second.tab_store.active_pane).toBe("secondary");
    });

    it("restores the old layout with its single secondary tab", async () => {
      const { service, tab_store } = create_setup();

      await service.restore_tabs({
        tabs: [
          { kind: "note", note_path: a, is_pinned: false, cursor: null },
          {
            kind: "note",
            note_path: b,
            is_pinned: false,
            cursor: null,
            pane: "secondary",
          },
        ],
        active_tab_path: a,
        active_pane: "secondary",
        split_direction: "vertical",
      });

      expect(tab_store.active_tab_id).toBe(a);
      expect(tab_store.secondary_active_tab_id).toBe(side(b));
      expect(tab_store.active_pane).toBe("secondary");
      expect(tab_store.split_direction).toBe("vertical");
    });

    it("restores unsplit when the secondary pane's notes no longer exist", async () => {
      const { service, tab_store, note_service } = create_setup();
      note_service.read_note.mockRejectedValue(new Error("not found"));

      await service.restore_tabs({
        tabs: [
          { kind: "note", note_path: a, is_pinned: false, cursor: null },
          {
            kind: "note",
            note_path: b,
            is_pinned: false,
            cursor: null,
            pane: "secondary",
          },
          {
            kind: "note",
            note_path: c,
            is_pinned: false,
            cursor: null,
            pane: "secondary",
          },
        ],
        active_tab_path: a,
        secondary_active_tab_path: b,
        active_pane: "secondary",
      });
      await service.load_secondary_note();
      await service.load_secondary_note();

      expect(tab_store.is_split).toBe(false);
      expect(tab_store.active_pane).toBe("primary");
      expect(tab_store.tabs.map((t) => t.id)).toEqual([a]);
    });

    it("reloads the secondary pane's note from disk into its tab cache", async () => {
      const { service, tab_store, note_service } = create_setup();
      tab_store.open_tab(a, "a");
      tab_store.open_tab(b, "b", "secondary");
      note_service.read_note.mockResolvedValueOnce({
        meta: { ...note_meta(b), mtime_ms: 5 },
        markdown: "# fresh",
      });

      await service.reload_secondary_note(b);

      const cached = tab_store.get_cached_note(side(b));
      expect(cached?.markdown).toBe("# fresh");
      expect(cached?.meta.mtime_ms).toBe(5);
    });
  });
});
