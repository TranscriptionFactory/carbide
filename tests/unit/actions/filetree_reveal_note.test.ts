/** @vitest-environment jsdom */
import { describe, expect, it, vi } from "vitest";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_folder_actions } from "$lib/features/folder/application/folder_actions";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { PAGE_SIZE } from "$lib/shared/constants/pagination";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import type { FileTreeMode } from "$lib/shared/types/editor_settings";
import { create_effect_probe } from "../helpers/effect_probe.svelte";
import { flushSync } from "../helpers/svelte_client_runtime";
import { create_test_vault } from "../helpers/test_fixtures";
import { note_meta, open_note } from "../helpers/open_note_rename_harness";

function setup(folders: Record<string, string[]>) {
  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    vault: new VaultStore(),
    notes: new NotesStore(),
    editor: new EditorStore(),
    op: new OpStore(),
    tab: new TabStore(),
  };
  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });
  stores.vault.set_vault(create_test_vault());

  const load_page = (folder: string, offset: number) => {
    const paths = folders[folder] ?? [];
    for (const path of paths.slice(offset, offset + PAGE_SIZE)) {
      if (path.endsWith(".md")) stores.notes.add_note(note_meta(path));
      else stores.notes.add_folder_path(path);
    }
    return Promise.resolve({
      status: "loaded" as const,
      total_count: paths.length,
      has_more: offset + PAGE_SIZE < paths.length,
    });
  };
  const load_folder = vi.fn((folder: string) => load_page(folder, 0));
  const load_folder_page = vi.fn(load_page);
  const save_settings = vi.fn().mockResolvedValue({ status: "success" });

  register_folder_actions({
    registry,
    stores,
    services: {
      folder: { load_folder, load_folder_page },
      settings: { save_settings },
    },
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  } as never);

  const reveal = (path?: string) =>
    registry.execute(
      ACTION_IDS.filetree_reveal_note,
      ...(path === undefined ? [] : [{ note_path: path }]),
    );
  const has_note = (path: string) =>
    stores.notes.notes.some((note) => note.path === path);
  return { stores, reveal, has_note, load_folder, load_folder_page };
}

const many_notes = (count: number) =>
  Array.from(
    { length: count },
    (_, index) => `a/n-${String(index).padStart(4, "0")}.md`,
  );

describe("reveal a note in the file tree", () => {
  it("loads each folder above the note", async () => {
    const ctx = setup({ a: ["a/b"], "a/b": ["a/b/note.md"] });

    await ctx.reveal("a/b/note.md");

    expect(ctx.load_folder.mock.calls.map(([path]) => path)).toEqual([
      "a",
      "a/b",
    ]);
    expect(ctx.has_note("a/b/note.md")).toBe(true);
    expect([...ctx.stores.ui.filetree.expanded_paths]).toEqual(["a", "a/b"]);
    expect(ctx.stores.ui.filetree_revealed_note_path).toBe("a/b/note.md");
    expect(ctx.stores.ui.selected_folder_path).toBe("a/b");
  });

  it("does not load a folder again", async () => {
    const ctx = setup({ a: ["a/note.md"] });

    await ctx.reveal("a/note.md");
    await ctx.reveal("a/note.md");

    expect(ctx.load_folder).toHaveBeenCalledTimes(1);
    expect(ctx.load_folder_page).not.toHaveBeenCalled();
  });

  it("loads pages until the note is in the tree, and no more", async () => {
    const ctx = setup({ a: many_notes(PAGE_SIZE * 4) });
    const target = `a/n-${String(PAGE_SIZE * 2 + 1).padStart(4, "0")}.md`;

    await ctx.reveal(target);

    expect(ctx.has_note(target)).toBe(true);
    expect(ctx.load_folder_page.mock.calls.map((call) => call[1])).toEqual([
      PAGE_SIZE,
      PAGE_SIZE * 2,
    ]);
  });

  it("stops when the folder does not contain the note", async () => {
    const ctx = setup({ a: many_notes(PAGE_SIZE + 1) });

    await ctx.reveal("a/missing.md");

    expect(ctx.load_folder_page).toHaveBeenCalledTimes(1);
    expect(ctx.stores.ui.filetree_revealed_note_path).toBe("a/missing.md");
  });

  it("clears the revealed path before it reveals the same note again", async () => {
    const ctx = setup({ a: ["a/note.md"] });
    await ctx.reveal("a/note.md");
    const seen: string[] = [];
    const probe = create_effect_probe(() => {
      seen.push(ctx.stores.ui.filetree_revealed_note_path);
    });
    flushSync();

    await ctx.reveal("a/note.md");
    flushSync();
    probe.stop();

    expect(seen).toEqual(["a/note.md", "", "a/note.md"]);
  });

  it("reveals the open note when the command gives no path", async () => {
    const ctx = setup({ a: ["a/note.md"] });
    ctx.stores.editor.set_open_note(open_note("a/note.md", "text"));

    await ctx.reveal();

    expect(ctx.stores.ui.filetree_revealed_note_path).toBe("a/note.md");
  });

  it.each([
    ["there is no open note", null],
    ["the open note is a draft", "draft:1:Untitled-1"],
  ])("does nothing with no path when %s", async (_case, path) => {
    const ctx = setup({});
    if (path) ctx.stores.editor.set_open_note(open_note(path, "text"));

    await ctx.reveal();

    expect(ctx.stores.ui.filetree_revealed_note_path).toBe("");
    expect(ctx.stores.ui.filetree.expanded_paths.size).toBe(0);
  });

  it.each([
    ["recents", "tree"],
    ["bases", "tree"],
    ["tree", "tree"],
    ["drilldown", "drilldown"],
  ] as const)("in %s mode shows the %s mode", async (before, after) => {
    const ctx = setup({ a: ["a/note.md"] });
    ctx.stores.ui.set_editor_settings({
      ...DEFAULT_EDITOR_SETTINGS,
      file_tree_mode: before as FileTreeMode,
    });

    await ctx.reveal("a/note.md");

    expect(ctx.stores.ui.editor_settings.file_tree_mode).toBe(after);
  });
});
