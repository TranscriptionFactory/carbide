import { tick } from "svelte";
import { vi } from "vitest";
import { flushSync, mount, unmount } from "./svelte_client_runtime";
import type { AppContext } from "$lib/app/di/create_app_context";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { EditorService } from "$lib/features/editor/application/editor_service";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import SourceEditorContent from "$lib/features/editor/ui/source_editor_content.svelte";
import { FolderService } from "$lib/features/folder/application/folder_service";
import { LinkRepairService } from "$lib/features/links/application/link_repair_service";
import { NoteService } from "$lib/features/note/application/note_service";
import type { AssetsPort } from "$lib/features/note/ports";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import type { SearchPort } from "$lib/features/search/ports";
import { SecondaryEditorManager } from "$lib/features/tab/application/secondary_editor_manager.svelte";
import { TabService } from "$lib/features/tab/application/tab_service";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import SecondaryNoteEditor from "$lib/features/tab/ui/secondary_note_editor.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import type { VaultSettingsPort } from "$lib/features/vault";
import { create_editor_sync_reactor } from "$lib/reactors/editor_sync.reactor.svelte";
import { create_secondary_note_load_reactor } from "$lib/reactors/secondary_note_load.reactor.svelte";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import { set_mock_app_context } from "./mock_app_context";
import { create_mock_index_port, create_mock_notes_port } from "./mock_ports";
import { editor_callbacks, note_meta } from "./open_note_rename_harness";
import { create_test_vault } from "./test_fixtures";

export type Pane = "primary" | "secondary";
type DiskFile = { markdown: string; mtime_ms: number };

export function hold() {
  let release: () => void = () => {};
  let started: () => void = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  const reached = new Promise<void>((resolve) => {
    started = resolve;
  });
  return {
    reached,
    release,
    wait: () => {
      started();
      return released;
    },
  };
}

function macrotask() {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

export function create_disk(files: Record<string, string>) {
  const entries = new Map<string, DiskFile>(
    Object.entries(files).map(([path, markdown]) => [
      path,
      { markdown, mtime_ms: 100 },
    ]),
  );
  let clock = 100;
  const read = (path: string) => {
    const file = entries.get(path);
    if (!file) throw new Error(`${path}: file not found`);
    return file;
  };
  return {
    read,
    text: (path: string) => read(path).markdown,
    write: (path: string, markdown: string, expected_mtime?: number) => {
      const current = entries.get(path);
      if (expected_mtime !== undefined && current?.mtime_ms !== expected_mtime)
        throw new Error("conflict:mtime_mismatch");
      clock += 100;
      entries.set(path, { markdown, mtime_ms: clock });
      return clock;
    },
    move: (from: string, to: string) => {
      entries.set(to, read(from));
      entries.delete(from);
    },
  };
}

export function create_link_repair_harness(options: {
  files: Record<string, string>;
  sources?: string[];
  rewrite?: (markdown: string, old_path: string, new_path: string) => string;
}) {
  const disk = create_disk(options.files);
  const vault = create_test_vault();
  const vault_store = new VaultStore();
  vault_store.set_vault(vault);
  const notes_store = new NotesStore();
  notes_store.set_notes(Object.keys(options.files).map(note_meta));
  const tab_store = new TabStore();
  const ui = new UIStore();
  const editor_port = create_prosemirror_editor_port();

  const notes_port = create_mock_notes_port();
  const steps = {
    before_write: (_path: string): Promise<void> => Promise.resolve(),
    after_write: (_path: string): Promise<void> => Promise.resolve(),
    rewrite: (_path: string): Promise<void> => Promise.resolve(),
    index: (_path: string): Promise<void> => Promise.resolve(),
  };
  const reads: string[] = [];
  const open_state = (path: string): OpenNoteState => {
    const file = disk.read(path);
    return {
      meta: { ...note_meta(path), mtime_ms: file.mtime_ms },
      markdown: as_markdown_text(file.markdown),
      buffer_id: path,
      is_dirty: false,
    };
  };
  notes_port.read_note = async (_vault_id, path) => {
    reads.push(path);
    await macrotask();
    const { meta, markdown } = open_state(path);
    return { meta, markdown };
  };
  notes_port.write_note = async (_vault_id, path, markdown, mtime) => {
    await steps.before_write(path);
    await macrotask();
    const written = disk.write(path, markdown, mtime);
    await steps.after_write(path);
    return written;
  };
  notes_port.write_and_index_note = async (
    _vault_id,
    path,
    markdown,
    mtime,
  ) => {
    await macrotask();
    return { new_mtime: disk.write(path, markdown, mtime), blurb: "" };
  };
  notes_port.move_items = (_vault_id, items, folder) =>
    Promise.resolve(
      items.map((item) => {
        const new_path = `${folder}/${item.path.split("/").pop() ?? ""}`;
        disk.move(item.path, new_path);
        return {
          path: item.path,
          new_path,
          success: true,
          error: null,
          target_exists: false,
          replaced_trash_id: null,
        };
      }),
    );

  const index_port = create_mock_index_port();
  index_port.upsert_note = (_vault_id, path) => steps.index(path);

  const rewrite =
    options.rewrite ??
    ((markdown: string) => markdown.replaceAll("[[old]]", "[[new]]"));
  const search_port = {
    find_link_sources: vi.fn().mockResolvedValue(options.sources ?? []),
    rewrite_note_links: async (
      _vault_id: string,
      markdown: string,
      old_path: string,
      new_path: string,
    ) => {
      await steps.rewrite(new_path);
      await macrotask();
      const rewritten = rewrite(markdown, old_path, new_path);
      return { markdown: rewritten, changed: rewritten !== markdown };
    },
  } as unknown as SearchPort;

  const primary_store = new EditorStore();
  const primary = new EditorService(
    editor_port,
    vault_store,
    primary_store,
    new OpStore(),
    editor_callbacks,
  );
  const secondary = new SecondaryEditorManager(
    editor_port,
    vault_store,
    new OpStore(),
    tab_store,
    editor_callbacks,
  );
  const link_repair = new LinkRepairService(
    notes_port,
    search_port,
    index_port,
    primary_store,
    tab_store,
    (path) => {
      primary.close_buffer(path);
    },
    () => {},
    () => ({
      primary,
      secondary: secondary.get_editor(),
      secondary_store: secondary.get_editor_store(),
      is_vault_open: (vault_id: string) => vault_store.vault?.id === vault_id,
    }),
  );
  const op_store = new OpStore();
  const note_service = new NoteService(
    notes_port,
    index_port,
    {} as AssetsPort,
    vault_store,
    notes_store,
    primary_store,
    op_store,
    primary,
    () => 1,
    link_repair,
    undefined,
    secondary,
    undefined,
    undefined,
    undefined,
    tab_store,
  );
  const folder_service = new FolderService(
    notes_port,
    index_port,
    vault_store,
    notes_store,
    primary_store,
    tab_store,
    op_store,
    () => 1,
    link_repair,
    null,
    note_service,
  );
  const tab_service = new TabService(
    {} as VaultSettingsPort,
    vault_store,
    tab_store,
    notes_store,
    note_service,
  );
  set_mock_app_context({
    stores: {
      editor: primary_store,
      tab: tab_store,
      ui,
      diagnostics: { active_diagnostics: [] },
      lsp: { set_hover: vi.fn() },
    },
    action_registry: { execute: vi.fn() },
    services: { editor: primary },
    secondary_editor_manager: secondary,
  } as unknown as Partial<AppContext>);

  const cleanups: (() => void)[] = [];
  const add_root = () => {
    const root = document.createElement("div");
    document.body.append(root);
    cleanups.push(() => {
      root.remove();
    });
    return root;
  };

  const settle = async () => {
    await macrotask();
    flushSync();
    await tick();
    await macrotask();
  };

  async function open_primary(path: string) {
    tab_store.open_tab(as_note_path(path), path);
    const note = open_state(path);
    primary_store.set_open_note(note);
    if (primary.is_mounted()) {
      flushSync();
      return;
    }
    await primary.mount({ root: add_root(), note });
    cleanups.push(create_editor_sync_reactor(primary_store, primary));
    await settle();
  }

  async function open_secondary(path: string) {
    tab_store.open_tab(as_note_path(path), path, "secondary");
    cleanups.push(create_secondary_note_load_reactor(tab_store, tab_service));
    const component = mount(SecondaryNoteEditor, { target: add_root() });
    cleanups.push(() => {
      void unmount(component);
    });
    await vi.waitFor(() => {
      flushSync();
      if (!secondary.get_editor()?.is_mounted())
        throw new Error("second pane is not mounted");
    });
  }

  async function enter_source_mode() {
    primary_store.set_editor_mode("source");
    const component = mount(SourceEditorContent, {
      target: add_root(),
      props: {
        initial_markdown: primary_store.open_note?.markdown ?? "",
        on_markdown_change: () => {},
        on_dirty_change: (is_dirty: boolean) => {
          const id = primary_store.open_note?.meta.id;
          if (id) primary_store.set_dirty(id, is_dirty);
        },
        on_cursor_change: () => {},
      },
    });
    cleanups.push(() => {
      void unmount(component);
    });
    await vi.waitFor(() => {
      if (!primary_store.source_view_getter?.())
        throw new Error("source editor is not mounted");
    });
  }

  function pane_editor(pane: Pane): EditorService {
    const editor = pane === "primary" ? primary : secondary.get_editor();
    if (!editor) throw new Error(`${pane} pane has no editor`);
    return editor;
  }
  function pane_store(pane: Pane): EditorStore {
    const store =
      pane === "primary" ? primary_store : secondary.get_editor_store();
    if (!store) throw new Error(`${pane} pane has no store`);
    return store;
  }

  function type(pane: Pane, text: string) {
    if (pane === "primary" && primary_store.editor_mode === "source") {
      primary_store
        .source_view_getter?.()
        ?.dispatch({ changes: { from: 0, insert: text } });
      return;
    }
    const view = pane_editor(pane).get_editor_view();
    if (!view) throw new Error(`${pane} pane has no view`);
    view.dispatch(view.state.tr.insertText(text, 1));
  }

  function shown(pane: Pane) {
    pane_editor(pane).flush();
    const note = pane_store(pane).open_note;
    return {
      path: note?.meta.path as string | undefined,
      markdown: note?.markdown as string | undefined,
      is_dirty: note?.is_dirty,
      mtime_ms: note?.meta.mtime_ms,
    };
  }

  return {
    disk,
    reads,
    steps,
    vault,
    vault_store,
    tab_store,
    primary,
    primary_store,
    secondary,
    link_repair,
    note_service,
    folder_service,
    open_state,
    open_primary,
    open_secondary,
    enter_source_mode,
    settle,
    type,
    shown,
    repair: () =>
      link_repair.repair_links(vault.id, new Map([["old.md", "new.md"]])),
    dispose: () => {
      for (const cleanup of cleanups.reverse()) cleanup();
      primary.unmount();
      secondary.destroy();
    },
  };
}

export type LinkRepairHarness = ReturnType<typeof create_link_repair_harness>;
