import { describe, expect, it, vi } from "vitest";
import { LinkRepairService } from "$lib/features/links/application/link_repair_service";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import type { SearchPort } from "$lib/features/search/ports";
import {
  as_markdown_text,
  as_note_path,
  type MarkdownText,
} from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";
import {
  create_mock_index_port,
  create_mock_notes_port,
} from "../helpers/mock_ports";

const VAULT_ID = create_test_vault().id;
const SOURCE = as_note_path("source.md");
const RENAME = new Map([["old.md", "new.md"]]);
const WRITTEN_MTIME = 900;

function open_note(markdown: string, is_dirty: boolean) {
  return {
    meta: {
      id: SOURCE,
      path: SOURCE,
      name: "source",
      title: "source",
      blurb: "",
      mtime_ms: 500,
      ctime_ms: 0,
      size_bytes: 0,
      file_type: null,
    },
    markdown: as_markdown_text(markdown),
    buffer_id: "source-buffer",
    is_dirty,
  };
}

function setup() {
  const primary_store = new EditorStore();
  const secondary_store = new EditorStore();
  const tab_store = new TabStore();
  const notes_port = create_mock_notes_port();
  const write_note = vi.fn().mockResolvedValue(WRITTEN_MTIME);
  notes_port.write_note = write_note;
  notes_port.read_note = vi
    .fn()
    .mockImplementation((_vault_id: string, path: string) =>
      Promise.resolve({
        meta: { ...open_note("", false).meta, id: path, path },
        markdown: as_markdown_text(path === SOURCE ? "on disk [[old]]" : ""),
      }),
    );

  const live: { primary: string | null; secondary: string | null } = {
    primary: null,
    secondary: null,
  };
  const editor = (store: EditorStore, pane: "primary" | "secondary") => ({
    flush: () => {
      const note = store.open_note;
      if (!note) return null;
      const text = live[pane];
      if (text !== null)
        store.set_markdown(note.meta.id, as_markdown_text(text));
      return { note_id: note.meta.id, markdown: note.markdown };
    },
    flush_shared_document: () => {},
    mark_clean: () => {},
    sync_visual_from_markdown_undoable: vi.fn((markdown: string) => {
      live[pane] = markdown;
    }),
  });
  const secondary = editor(secondary_store, "secondary");

  const rewrite_note_links = vi
    .fn()
    .mockImplementation((_vault_id: string, markdown: MarkdownText) =>
      Promise.resolve({
        markdown: markdown.replaceAll("[[old]]", "[[new]]"),
        changed: markdown.includes("[[old]]"),
      }),
    );
  const on_file_written = vi.fn();
  const service = new LinkRepairService(
    notes_port,
    {
      find_link_sources: vi.fn().mockResolvedValue([SOURCE]),
      rewrite_note_links,
    } as unknown as SearchPort,
    create_mock_index_port(),
    primary_store,
    tab_store,
    () => {},
    on_file_written,
    () => ({
      primary: editor(primary_store, "primary"),
      secondary,
      secondary_store,
      is_vault_open: () => true,
    }),
  );
  return {
    primary_store,
    secondary_store,
    secondary,
    tab_store,
    write_note,
    rewrite_note_links,
    on_file_written,
    live,
    repair: () => service.repair_links(VAULT_ID, RENAME),
  };
}

describe("link repair of open notes", () => {
  it("gives a clean open note the mtime of the write and no conflict", async () => {
    const test = setup();
    test.primary_store.set_open_note(open_note("a [[old]]", false));

    const result = await test.repair();

    expect(test.write_note).toHaveBeenCalledWith(
      VAULT_ID,
      SOURCE,
      "a [[new]]",
      500,
    );
    expect(test.primary_store.open_note?.markdown).toBe("a [[new]]");
    expect(test.primary_store.open_note?.meta.mtime_ms).toBe(WRITTEN_MTIME);
    expect(test.on_file_written).toHaveBeenCalledWith(SOURCE, WRITTEN_MTIME);
    expect(test.tab_store.has_conflict(SOURCE)).toBe(false);
    expect(result).toEqual({ scanned: 2, rewritten: 1, failed: [] });
  });

  it("keeps typed text that the store does not have yet", async () => {
    const test = setup();
    test.primary_store.set_open_note(open_note("a [[old]]", true));
    test.live.primary = "a [[old]] typed";

    await test.repair();

    expect(test.primary_store.open_note?.markdown).toBe("a [[new]] typed");
    expect(test.primary_store.open_note?.is_dirty).toBe(true);
    expect(test.write_note).not.toHaveBeenCalled();
  });

  it("keeps text that the user types during the rewrite", async () => {
    const test = setup();
    test.primary_store.set_open_note(open_note("a [[old]]", false));
    test.rewrite_note_links.mockImplementationOnce(
      (_vault_id: string, markdown: string) => {
        test.primary_store.set_dirty(SOURCE, true);
        test.live.primary = "a [[old]] typed";
        return Promise.resolve({
          markdown: markdown.replace("old", "new"),
          changed: true,
        });
      },
    );

    await test.repair();

    expect(test.primary_store.open_note?.markdown).toBe("a [[new]] typed");
    expect(test.primary_store.open_note?.is_dirty).toBe(true);
    expect(test.write_note).not.toHaveBeenCalled();
  });

  it("updates unsaved text in the second pane and not the file below it", async () => {
    const test = setup();
    test.secondary_store.set_open_note(open_note("b [[old]]", true));
    test.live.secondary = "b [[old]] typed";

    const result = await test.repair();

    expect(
      test.secondary.sync_visual_from_markdown_undoable,
    ).toHaveBeenCalledWith("b [[new]] typed");
    expect(test.secondary_store.open_note?.markdown).toBe("b [[new]] typed");
    expect(test.secondary_store.open_note?.is_dirty).toBe(true);
    expect(test.write_note).not.toHaveBeenCalled();
    expect(result.rewritten).toBe(1);
  });

  it("updates unsaved text of a background tab and keeps the tab dirty", async () => {
    const test = setup();
    const tab = test.tab_store.open_tab(SOURCE, "source");
    test.tab_store.set_cached_note(tab.id, open_note("c [[old]] typed", true));

    await test.repair();

    const cached = test.tab_store.get_cached_note(tab.id);
    expect(cached?.markdown).toBe("c [[new]] typed");
    expect(cached?.is_dirty).toBe(true);
    expect(test.write_note).not.toHaveBeenCalled();
  });

  it("names a note whose write is refused", async () => {
    const test = setup();
    test.write_note.mockRejectedValue(new Error("permission denied"));

    const result = await test.repair();

    expect(result).toEqual({ scanned: 2, rewritten: 0, failed: [SOURCE] });
  });
});
