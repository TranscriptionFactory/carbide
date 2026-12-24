/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
import SidebarStarredView from "$lib/app/bootstrap/ui/sidebar_starred_view.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import { mock_tree_viewport } from "../../../helpers/file_tree_harness";
import { note_meta } from "../../../helpers/open_note_rename_harness";
import { render_with_app_context } from "../../../helpers/render_with_app_context";
import { flushSync } from "../../../helpers/svelte_client_runtime";

const PATHS = Array.from(
  { length: 60 },
  (_, i) => `n-${String(i).padStart(2, "0")}.md`,
);
const REVEALED = "n-55.md";

let restore_viewport: () => void;

beforeEach(() => {
  restore_viewport = mock_tree_viewport(300);
});

afterEach(() => {
  restore_viewport();
  document.body.innerHTML = "";
});

it("Starred opens at the top, and an old reveal stays in the explorer", async () => {
  const stores = {
    ui: new UIStore(),
    notes: new NotesStore(),
    editor: new EditorStore(),
    git: new GitStore(),
  };
  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });
  stores.notes.set_notes(PATHS.map(note_meta));
  stores.notes.set_starred_paths(PATHS);
  stores.ui.set_filetree_revealed_note_path(REVEALED);

  const view = render_with_app_context(SidebarStarredView as never, {
    app_context: { stores, action_registry: { execute: vi.fn() } } as never,
    props: {} as never,
  });
  for (let i = 0; i < 4; i += 1) {
    flushSync();
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }

  expect(
    view.target.querySelectorAll("[role='treeitem']").length,
  ).toBeGreaterThan(0);
  expect(view.target.querySelector("[role='tree']")?.scrollTop).toBe(0);
  view.cleanup();
  expect(stores.ui.filetree_revealed_note_path).toBe(REVEALED);
});
