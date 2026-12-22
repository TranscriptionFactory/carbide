import { flushSync } from "svelte";
import { vi } from "vitest";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import {
  EditorService,
  type EditorServiceCallbacks,
} from "$lib/features/editor/application/editor_service";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { NoteService } from "$lib/features/note/application/note_service";
import { FolderService } from "$lib/features/folder/application/folder_service";
import { create_editor_sync_reactor } from "$lib/reactors/editor_sync.reactor.svelte";
import type { SecondaryEditorManager } from "$lib/features/tab/application/secondary_editor_manager.svelte";
import type { AssetsPort } from "$lib/features/note/ports";
import type { OpenNoteState } from "$lib/shared/types/editor";
import type { NoteMeta } from "$lib/shared/types/note";
import { as_note_path, type NotePath } from "$lib/shared/types/ids";
import { create_open_note_state, create_test_vault } from "./test_fixtures";
import { create_mock_index_port, create_mock_notes_port } from "./mock_ports";

export const OLD_PATH = as_note_path("docs/old.md");

export const editor_callbacks: EditorServiceCallbacks = {
  on_internal_link_click: vi.fn(),
  on_external_link_click: vi.fn(),
  on_image_paste_requested: vi.fn(),
  on_file_drop_requested: vi.fn(),
};

export function note_meta(path: string): NoteMeta {
  const name = (path.split("/").pop() ?? path).replace(/\.md$/, "");
  return {
    id: as_note_path(path),
    path: as_note_path(path),
    name,
    title: name,
    blurb: "",
    mtime_ms: 1,
    ctime_ms: 0,
    size_bytes: 0,
    file_type: null,
  };
}

export function open_note(path: string, markdown: string): OpenNoteState {
  return create_open_note_state(note_meta(path), markdown);
}

export type RenameFlow = {
  name: string;
  new_path: NotePath;
  run: (ctx: RenameContext) => Promise<void>;
};

export type RenameContext = {
  note_service: NoteService;
  folder_service: FolderService;
  tab_store: TabStore;
};

export const RENAME_FLOWS: RenameFlow[] = [
  {
    name: "note rename",
    new_path: as_note_path("docs/new.md"),
    run: async ({ note_service, tab_store }) => {
      const new_path = as_note_path("docs/new.md");
      await note_service.rename_note(note_meta(OLD_PATH), new_path, false);
      tab_store.update_tab_path(OLD_PATH, new_path);
    },
  },
  {
    name: "note drag-move",
    new_path: as_note_path("archive/old.md"),
    run: async ({ folder_service }) => {
      await folder_service.move_items(
        [{ path: OLD_PATH, is_folder: false }],
        "archive",
        "fail",
      );
    },
  },
  {
    name: "folder rename",
    new_path: as_note_path("papers/old.md"),
    run: async ({ folder_service, tab_store }) => {
      await folder_service.rename_folder("docs", "papers");
      folder_service.apply_folder_rename("docs", "papers");
      tab_store.update_tab_path_prefix("docs/", "papers/");
    },
  },
  {
    name: "folder drag-move",
    new_path: as_note_path("archive/docs/old.md"),
    run: async ({ folder_service }) => {
      await folder_service.move_items(
        [{ path: "docs", is_folder: true }],
        "archive",
        "fail",
      );
    },
  },
];

export async function mount_editor(
  vault_store: VaultStore,
  note: OpenNoteState,
) {
  const editor_store = new EditorStore();
  const editor_service = new EditorService(
    create_prosemirror_editor_port(),
    vault_store,
    editor_store,
    new OpStore(),
    editor_callbacks,
  );
  editor_store.set_open_note(note);
  const root = document.createElement("div");
  document.body.appendChild(root);
  await editor_service.mount({ root, note });
  const stop_sync = create_editor_sync_reactor(editor_store, editor_service);
  flushSync();
  const view = editor_service.get_editor_view();
  if (!view) throw new Error("mounted editor has no view");
  return { editor_store, editor_service, view, stop_sync };
}

export type MountedEditor = Awaited<ReturnType<typeof mount_editor>>;

export function type_text(editor: MountedEditor, text: string) {
  editor.view.dispatch(editor.view.state.tr.insertText(text, 1));
}

export function create_vault_fixture() {
  const vault_store = new VaultStore();
  const vault = create_test_vault();
  vault_store.set_vault(vault);
  const notes_store = new NotesStore();
  const notes_port = create_mock_notes_port();
  const index_port = create_mock_index_port();
  const notes = [note_meta(OLD_PATH), note_meta("other.md")];
  notes_port._mock_notes.set(vault.id, notes);
  notes_port._mock_folders.set(vault.id, ["docs", "archive"]);
  notes_store.set_notes(notes);
  notes_store.add_folder_path("docs");
  notes_store.add_folder_path("archive");
  return { vault_store, notes_store, notes_port, index_port };
}

export function create_rename_services(args: {
  fixture: ReturnType<typeof create_vault_fixture>;
  editor_store: EditorStore;
  editor_service: EditorService;
  tab_store: TabStore;
  secondary_editor_manager?: SecondaryEditorManager;
}): RenameContext {
  const { fixture, editor_store, editor_service, tab_store } = args;
  const op_store = new OpStore();
  const note_service = new NoteService(
    fixture.notes_port,
    fixture.index_port,
    {} as AssetsPort,
    fixture.vault_store,
    fixture.notes_store,
    editor_store,
    op_store,
    editor_service,
    () => 1,
    null,
    undefined,
    args.secondary_editor_manager,
  );
  const folder_service = new FolderService(
    fixture.notes_port,
    fixture.index_port,
    fixture.vault_store,
    fixture.notes_store,
    editor_store,
    tab_store,
    op_store,
    () => 1,
    null,
    null,
    note_service,
  );
  return { note_service, folder_service, tab_store };
}
