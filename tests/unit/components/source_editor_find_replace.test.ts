/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import type { EditorView as SourceEditorView } from "@codemirror/view";
import { undo } from "@codemirror/commands";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type {
  ActionRegistry,
  AppAction,
} from "$lib/app/action_registry/action_registry";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import type { AppContext } from "$lib/app/di/create_app_context";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { EditorService } from "$lib/features/editor/application/editor_service";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import SourceEditorContent from "$lib/features/editor/ui/source_editor_content.svelte";
import { register_find_in_file_actions } from "$lib/features/search/application/find_in_file_actions";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { create_find_in_file_reactor } from "$lib/reactors/find_in_file.reactor.svelte";
import type {
  CursorInfo,
  EditorSelectionSnapshot,
  OpenNoteState,
} from "$lib/shared/types/editor";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import {
  clear_mock_app_context,
  set_mock_app_context,
} from "../helpers/mock_app_context";
import { create_test_vault } from "../helpers/test_fixtures";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../helpers/mock_app_context"),
);

// Longer than the visual document's serialize debounce, so a stale visual
// document that overwrites the source text shows in the assertion.
const STORE_SYNC_MS = 400;

function create_open_note(note_path: string, markdown: string): OpenNoteState {
  const path = as_note_path(note_path);
  return {
    meta: {
      id: path,
      path,
      name: note_path.replace(/\.md$/, ""),
      title: note_path.replace(/\.md$/, ""),
      blurb: "",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: markdown.length,
      file_type: null,
    },
    markdown: as_markdown_text(markdown),
    buffer_id: path,
    is_dirty: false,
  };
}

const cleanups: Array<() => void> = [];

async function create_harness(markdown: string) {
  const editor_store = new EditorStore();
  const vault_store = new VaultStore();
  const ui = new UIStore();
  const search = new SearchStore();
  const tab = new TabStore();
  vault_store.set_vault(create_test_vault());

  const editor_service = new EditorService(
    create_prosemirror_editor_port(),
    vault_store,
    editor_store,
    new OpStore(),
    {
      on_internal_link_click: vi.fn(),
      on_external_link_click: vi.fn(),
      on_image_paste_requested: vi.fn(),
      on_file_drop_requested: vi.fn(),
    },
  );

  const actions = new Map<string, AppAction>();
  register_find_in_file_actions({
    registry: {
      register: (action: AppAction) => actions.set(action.id, action),
    } as unknown as ActionRegistry,
    stores: { ui, search, tab },
    services: { editor: editor_service },
  } as unknown as ActionRegistrationInput);

  const note = create_open_note("note.md", markdown);
  editor_store.set_open_note(note);
  const visual_root = document.createElement("div");
  document.body.append(visual_root);
  await editor_service.mount({ root: visual_root, note });

  set_mock_app_context({
    stores: {
      editor: editor_store,
      ui,
      diagnostics: { active_diagnostics: [] },
      lsp: { set_hover: vi.fn() },
    },
    action_registry: { execute: vi.fn() },
    services: { editor: editor_service },
  } as unknown as Partial<AppContext>);

  const dispose_reactor = create_find_in_file_reactor(
    ui,
    editor_store,
    editor_service,
    search,
    tab,
  );
  flushSync();

  cleanups.push(() => {
    dispose_reactor();
    editor_service.unmount();
    visual_root.remove();
  });

  function source_view(): SourceEditorView {
    const view = editor_store.source_view_getter?.();
    if (!view) throw new Error("source editor is not mounted");
    return view;
  }

  async function enter_source_mode() {
    editor_store.set_editor_mode("source");
    flushSync();
    const target = document.createElement("div");
    document.body.append(target);
    const component = mount(SourceEditorContent, {
      target,
      props: {
        initial_markdown: editor_store.open_note?.markdown ?? "",
        on_markdown_change: (md: string) => {
          editor_store.set_markdown(note.meta.id, as_markdown_text(md));
        },
        on_dirty_change: (dirty: boolean) => {
          editor_store.set_dirty(note.meta.id, dirty);
        },
        on_cursor_change: (cursor: CursorInfo) => {
          editor_store.set_cursor(note.meta.id, cursor);
        },
        on_selection_change: (selection: EditorSelectionSnapshot | null) => {
          editor_store.set_selection(note.meta.id, selection);
        },
      },
    });
    cleanups.push(() => {
      void unmount(component);
      target.remove();
    });
    await vi.waitFor(() => source_view(), { timeout: 10_000 });
    flushSync();
  }

  return {
    editor_store,
    editor_service,
    ui,
    search,
    visual_root,
    source_view,
    enter_source_mode,
    source_text: () => source_view().state.doc.toString(),
    selected_text: () => {
      const { from, to } = source_view().state.selection.main;
      return source_view().state.sliceDoc(from, to);
    },
    type_at: (from: number, insert: string) => {
      source_view().dispatch({
        changes: { from, insert },
        selection: { anchor: from + insert.length },
        userEvent: "input.type",
      });
      flushSync();
    },
    settle: async () => {
      await new Promise((resolve) => setTimeout(resolve, STORE_SYNC_MS));
      flushSync();
    },
    run: (id: string, ...args: unknown[]) => {
      const action = actions.get(id);
      if (!action) throw new Error(`action not registered: ${id}`);
      void action.execute(...args);
      flushSync();
    },
  };
}

type Harness = Awaited<ReturnType<typeof create_harness>>;

function find(h: Harness, query: string, replacement = "") {
  h.run(ACTION_IDS.find_in_file_open);
  h.run(ACTION_IDS.find_in_file_set_query, query);
  h.run(ACTION_IDS.find_in_file_set_replace_text, replacement);
}

beforeEach(() => {
  const rect = new DOMRect(0, 0, 1, 1);
  Range.prototype.getClientRects = () => [rect] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => rect;
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  clear_mock_app_context();
});

describe("find and replace in source mode", () => {
  it("counts a word that exists only in the typed source text", async () => {
    const h = await create_harness("alpha beta\n");
    await h.enter_source_mode();
    h.type_at(h.source_text().length, "\ngamma typed\n");
    await h.settle();

    find(h, "typed");

    expect(h.search.find_match_count).toBe(1);
    expect(h.selected_text()).toBe("typed");
  });

  it("keeps typed text through Replace All and changes only the matches", async () => {
    const h = await create_harness("alpha beta\n");
    await h.enter_source_mode();
    h.type_at(h.source_text().length, "\nalpha typed\n");
    await h.settle();

    find(h, "alpha", "OMEGA");
    h.run(ACTION_IDS.find_in_file_replace_all);
    await h.settle();

    const expected = "OMEGA beta\n\nOMEGA typed\n";
    expect(h.source_text()).toBe(expected);
    expect(h.editor_store.open_note?.markdown).toBe(expected);
    expect(h.editor_store.open_note?.is_dirty).toBe(true);
    expect(h.search.find_match_count).toBe(0);
  });

  it("keeps text typed just before Replace All, ahead of the store sync", async () => {
    const h = await create_harness("alpha beta\n");
    await h.enter_source_mode();
    find(h, "alpha", "OMEGA");
    h.type_at(h.source_text().length, "\nalpha late\n");

    h.run(ACTION_IDS.find_in_file_replace_all);
    await h.settle();

    expect(h.source_text()).toBe("OMEGA beta\n\nOMEGA late\n");
  });

  it("restores the text before Replace All with one undo", async () => {
    const h = await create_harness("alpha beta\n");
    await h.enter_source_mode();
    h.type_at(h.source_text().length, "\nalpha typed\n");
    const before = h.source_text();
    find(h, "alpha", "OMEGA");
    h.run(ACTION_IDS.find_in_file_replace_all);
    await h.settle();

    undo(h.source_view());
    flushSync();

    expect(h.source_text()).toBe(before);
    expect(h.search.find_match_count).toBe(2);
  });

  it("replaces only the active match and moves to the next one", async () => {
    const h = await create_harness("alpha one alpha two alpha three\n");
    await h.enter_source_mode();
    find(h, "alpha", "alphabet");
    h.run(ACTION_IDS.find_in_file_next);

    h.run(ACTION_IDS.find_in_file_replace_one);
    await h.settle();

    expect(h.source_text()).toBe("alpha one alphabet two alpha three\n");
    expect(h.ui.find_in_file.selected_match_index).toBe(2);
    expect(h.source_view().state.selection.main.from).toBe(
      h.source_text().lastIndexOf("alpha"),
    );
  });

  it("matches Markdown syntax that the visual document does not hold", async () => {
    const h = await create_harness("**alpha** and **beta**\n");
    await h.enter_source_mode();

    find(h, "**", "__");
    h.run(ACTION_IDS.find_in_file_replace_all);

    expect(h.source_text()).toBe("__alpha__ and __beta__\n");
  });

  it("limits Replace All to the selected passage after an edit above it", async () => {
    const h = await create_harness("alpha\nalpha\nalpha\nalpha\n");
    await h.enter_source_mode();
    h.source_view().dispatch({ selection: { anchor: 6, head: 17 } });
    find(h, "alpha", "X");
    expect(h.ui.find_in_file.scope).toBe("selection");
    expect(h.search.find_match_count).toBe(2);

    h.type_at(0, "new ");
    expect(h.ui.find_in_file.scope_range).toEqual({ from: 10, to: 21 });
    h.run(ACTION_IDS.find_in_file_replace_all);

    expect(h.source_text()).toBe("new alpha\nX\nX\nalpha\n");
  });

  it("refreshes the count and index while typing and leaves the cursor alone", async () => {
    const h = await create_harness("alpha alpha\n");
    await h.enter_source_mode();
    find(h, "alpha");
    h.run(ACTION_IDS.find_in_file_next);
    expect(h.ui.find_in_file.selected_match_index).toBe(1);

    h.type_at(8, "x");
    await h.settle();

    expect(h.search.find_match_count).toBe(1);
    expect(h.ui.find_in_file.selected_match_index).toBe(0);
    expect(h.source_view().state.selection.main.head).toBe(9);
    expect(h.selected_text()).toBe("");
  });

  it("moves an open search from the visual document to the source text", async () => {
    const h = await create_harness("**alpha** beta\n");
    find(h, "*");
    expect(h.search.find_match_count).toBe(0);
    h.ui.find_in_file.scope = "selection";
    h.ui.find_in_file.scope_range = { from: 1, to: 3 };

    await h.enter_source_mode();

    expect(h.search.find_match_count).toBe(4);
    expect(h.ui.find_in_file.scope).toBe("document");
    expect(h.ui.find_in_file.scope_range).toBeNull();
  });

  it("drops the selection scope when another note opens", async () => {
    const h = await create_harness("alpha\nalpha\nalpha\n");
    await h.enter_source_mode();
    h.source_view().dispatch({ selection: { anchor: 0, head: 11 } });
    find(h, "alpha");
    expect(h.search.find_match_count).toBe(2);

    h.editor_store.set_open_note(
      create_open_note("other.md", "beta\nalpha\nalpha\nalpha\n"),
    );
    flushSync();

    expect(h.ui.find_in_file.scope).toBe("document");
    expect(h.ui.find_in_file.scope_range).toBeNull();
    expect(h.search.find_match_count).toBe(3);
  });

  it("changes nothing while the source editor is not mounted", async () => {
    const h = await create_harness("alpha beta\n");
    find(h, "alpha", "OMEGA");
    h.editor_store.set_editor_mode("source");

    h.editor_service.replace_all_matches("OMEGA");
    h.editor_service.replace_at_match(0, "OMEGA");

    expect(h.editor_service.get_markdown()).toBe("alpha beta\n");
  });

  it("replaces in the visual document in visual mode", async () => {
    const h = await create_harness("alpha beta\n");
    find(h, "alpha", "OMEGA");
    expect(h.search.find_match_count).toBe(1);

    h.run(ACTION_IDS.find_in_file_replace_all);

    expect(h.editor_service.get_markdown().trim()).toBe("OMEGA beta");
  });

  it.each(["source", "visual"])(
    "changes only the matches after İ in %s mode",
    async (mode) => {
      const h = await create_harness("İstanbul foo bar foo\n");
      if (mode === "source") await h.enter_source_mode();
      find(h, "FOO", "X");
      expect(h.search.find_match_count).toBe(2);

      h.run(ACTION_IDS.find_in_file_replace_all);
      await h.settle();

      expect(h.editor_store.open_note?.markdown.trim()).toBe(
        "İstanbul X bar X",
      );
    },
  );
});
