import { tick } from "svelte";
import { vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import SidebarFileTree from "$lib/app/bootstrap/ui/sidebar_file_tree.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { register_folder_actions } from "$lib/features/folder/application/folder_actions";
import { FolderService } from "$lib/features/folder/application/folder_service";
import { flatten_filetree } from "$lib/features/folder/domain/flatten_filetree";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { register_note_actions } from "$lib/features/note/application/note_actions";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import type { MoveItem } from "$lib/shared/types/filetree";
import type { NotePath } from "$lib/shared/types/ids";
import type { NoteMeta } from "$lib/shared/types/note";
import { parent_folder_path } from "$lib/shared/utils/path";
import { create_mock_index_port, create_mock_notes_port } from "./mock_ports";
import { note_meta } from "./open_note_rename_harness";
import { render_with_app_context } from "./render_with_app_context";
import { flushSync } from "./svelte_client_runtime";
import { create_test_vault } from "./test_fixtures";

type LinkedSource = { id: string; name: string; enabled: boolean };

const frame = () =>
  new Promise((resolve) => {
    requestAnimationFrame(resolve);
  });

function create_disk(entries: string[]) {
  const paths = new Set(entries);
  const rename = (from: string, to: string) => {
    for (const path of [...paths]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      paths.delete(path);
      paths.add(`${to}${path.slice(from.length)}`);
    }
  };
  const remove = (target: string) => {
    for (const path of [...paths]) {
      if (path === target || path.startsWith(`${target}/`)) paths.delete(path);
    }
  };
  const list = (folder: string, offset: number, limit: number) => {
    if (folder && !paths.has(folder)) throw new Error(`no folder ${folder}`);
    const children = [...paths]
      .filter((path) => parent_folder_path(path) === folder)
      .sort();
    const page = children.slice(offset, offset + limit);
    const is_note = (path: string) => path.endsWith(".md");
    return {
      notes: page.filter(is_note).map(note_meta),
      subfolders: page.filter((path) => !is_note(path)),
      total_count: children.length,
      has_more: offset + limit < children.length,
    };
  };
  return { paths, rename, remove, list };
}

// The real refresh, rename and move actions run on the real stores. Only the
// disk is in memory. Each disk read takes a frame, so the page renders between
// the steps of a refresh.
export async function render_refreshable_tree(entries: string[]) {
  const disk = create_disk(entries);
  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    vault: new VaultStore(),
    notes: new NotesStore(),
    editor: new EditorStore(),
    op: new OpStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    assistant_proposals: new AssistantProposalStore(),
    git: new GitStore(),
    reference: { linked_sources: [] as LinkedSource[] },
  };
  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });
  stores.vault.set_vault(create_test_vault());

  const notes_port = {
    ...create_mock_notes_port(),
    clear_folder_cache: () => Promise.resolve(),
    list_folder_contents: vi.fn(
      async (
        _vault: unknown,
        folder: string,
        offset: number,
        limit: number,
      ) => {
        await frame();
        return disk.list(folder, offset, limit);
      },
    ),
    rename_folder: (_vault: unknown, from: string, to: string) => {
      disk.rename(from, to);
      return Promise.resolve();
    },
    move_items: (_vault: unknown, items: MoveItem[], folder: string) =>
      Promise.resolve(
        items.map(({ path }) => {
          const new_path = `${folder}/${path.split("/").at(-1) ?? ""}`;
          disk.rename(path, new_path);
          return { path, new_path, success: true, error: null };
        }),
      ),
  };
  const index_port = {
    ...create_mock_index_port(),
    rename_note_path: () => frame().then(() => undefined),
  };
  const folder = new FolderService(
    notes_port as never,
    index_port as never,
    stores.vault,
    stores.notes,
    stores.editor,
    stores.tab,
    stores.op,
    () => 1,
  );
  const note = {
    rename_note: async (meta: NoteMeta, new_path: NotePath) => {
      disk.rename(meta.path, new_path);
      stores.notes.rename_note(meta.path, new_path);
      await frame();
      return { status: "renamed" };
    },
    reset_rename_operation: vi.fn(),
    secondary_open_note: () => null,
  };
  const input = {
    registry,
    stores,
    services: { folder, note },
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  };
  registry.register({
    id: ACTION_IDS.canvas_repair_refs,
    label: "stub",
    execute: vi.fn(),
  });
  register_note_actions(input as never);
  register_folder_actions(input as never);

  const settle = async () => {
    for (let i = 0; i < 4; i += 1) {
      flushSync();
      await tick();
      await frame();
    }
  };
  const run = async (id: string, ...args: unknown[]) => {
    await registry.execute(id, ...args);
    await settle();
  };

  await run(ACTION_IDS.folder_refresh_tree);
  const nodes = () =>
    flatten_filetree({
      notes: stores.notes.notes,
      folder_paths: stores.notes.folder_paths,
      files: stores.notes.files,
      expanded_paths: stores.ui.filetree.expanded_paths,
      load_states: stores.ui.filetree.load_states,
      error_messages: stores.ui.filetree.error_messages,
      show_hidden_files: false,
      pagination: stores.ui.filetree.pagination,
    });
  const view = render_with_app_context(SidebarFileTree as never, {
    app_context: { stores, action_registry: registry } as never,
    props: {
      get nodes() {
        return nodes();
      },
    } as never,
  });
  await settle();

  const visible_paths = () =>
    nodes()
      .filter((node) => !node.is_load_more)
      .map((node) => node.path);
  const path_of = (element: Element | null) => {
    const wrapper = element?.closest<HTMLElement>("[data-tree-index]");
    return wrapper
      ? (nodes()[Number(wrapper.dataset.treeIndex)]?.path ?? null)
      : null;
  };
  const row = (path: string) => {
    const element = [
      ...view.target.querySelectorAll<HTMLElement>("[role='treeitem']"),
    ].find((entry) => path_of(entry) === path);
    if (!element) throw new Error(`no row for ${path}`);
    return element;
  };

  return {
    ...view,
    disk,
    stores,
    run,
    row,
    settle,
    list_folder_contents: notes_port.list_folder_contents,
    visible_paths,
    refresh: () => run(ACTION_IDS.folder_refresh_tree),
    expand: (path: string) => run(ACTION_IDS.folder_toggle, path),
    focus: async (path: string) => {
      row(path).focus();
      await settle();
    },
    press: async (key: string) => {
      document.activeElement?.dispatchEvent(
        new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
      );
      await settle();
    },
    focused: () =>
      document.activeElement?.getAttribute("role") === "treeitem"
        ? path_of(document.activeElement)
        : null,
    inline_rename: async (
      kind: "note" | "folder",
      path: string,
      draft: string,
    ) => {
      await run(ACTION_IDS.file_start_inline_rename, kind, path, path);
      await run(ACTION_IDS.file_update_inline_rename, draft);
      await run(
        kind === "note"
          ? ACTION_IDS.note_commit_inline_rename
          : ACTION_IDS.folder_commit_inline_rename,
      );
    },
  };
}
