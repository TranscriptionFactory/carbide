import { vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { register_note_actions } from "$lib/features/note/application/note_actions";
import { register_document_actions } from "$lib/features/document/application/document_actions";
import { CanvasStore } from "$lib/features/canvas";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { GraphStore } from "$lib/features/graph";
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { TaskStore } from "$lib/features/task/state/task_store.svelte";
import { OutlineStore } from "$lib/features/outline";
import { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import { DocumentStore } from "$lib/features/document/state/document_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import {
  as_markdown_text,
  as_note_path,
  as_vault_id,
} from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import type { Vault } from "$lib/shared/types/vault";
import type { NoteOpenResult } from "$lib/features/note/types/note_service_result";

export function make_note(path: string): OpenNoteState {
  const name = path.split("/").pop() ?? path;
  const title = name.replace(/\.md$/, "");
  return {
    meta: {
      id: as_note_path(path),
      path: as_note_path(path),
      name,
      title,
      blurb: "",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: 100,
      file_type: null,
    },
    markdown: as_markdown_text(`# ${title}`),
    buffer_id: path,
    is_dirty: false,
  };
}

export function make_vault(
  id = "vault1",
  path = "/vaults/v1",
  mode: "vault" | "browse" = "browse",
): Vault {
  return {
    id: as_vault_id(id),
    name: id,
    path,
    note_count: 0,
    created_at: 0,
    mode,
  } as Vault;
}

export function create_note_open_harness() {
  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    vault: new VaultStore(),
    notes: new NotesStore(),
    editor: new EditorStore(),
    op: new OpStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    git: new GitStore(),
    graph: new GraphStore(),
    bases: new BasesStore(),
    task: new TaskStore(),
    outline: new OutlineStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    assistant_proposals: new AssistantProposalStore(),
  };

  stores.ui.set_editor_settings({ ...DEFAULT_EDITOR_SETTINGS });

  const open_note_results = new Map<string, OpenNoteState>();

  const services = {
    reference: {
      resolve_linked_note_file_path: vi
        .fn()
        .mockResolvedValue(null as string | null),
    },
    vault: {
      resolve_file_to_vault: vi.fn(),
    },
    note: {
      open_note: vi.fn((note_path: string): Promise<NoteOpenResult> => {
        const note = open_note_results.get(note_path) ?? make_note(note_path);
        open_note_results.set(note_path, note);
        stores.editor.set_open_note(note);
        stores.notes.add_note(note.meta);
        return Promise.resolve({
          status: "opened" as const,
          selected_folder_path: note_path.includes("/")
            ? note_path.substring(0, note_path.lastIndexOf("/"))
            : "",
        });
      }),
      save_note: vi.fn().mockResolvedValue({ status: "saved" }),
      keep_unsaved_open_note: vi.fn(),
      flush_secondary_note: vi.fn(),
      scroll_secondary_to_place: vi.fn(),
      write_note_content: vi.fn().mockResolvedValue(undefined),
      create_new_note: vi.fn(),
      secondary_open_note: vi.fn(() => null),
      open_wiki_link: vi.fn((note_path: string): Promise<NoteOpenResult> => {
        const note = open_note_results.get(note_path) ?? make_note(note_path);
        open_note_results.set(note_path, note);
        stores.editor.set_open_note(note);
        return Promise.resolve({
          status: "opened" as const,
          selected_folder_path: "",
        });
      }),
    },
    folder: {},
    settings: {},
    search: {
      resolve_note_link: vi.fn(),
      resolve_wiki_link: vi.fn(),
    },
    document: {
      open_document: vi.fn().mockResolvedValue(undefined),
      close_document: vi.fn(),
    },
    editor: {
      flush: vi.fn().mockReturnValue(null),
      mount: vi.fn().mockResolvedValue(undefined),
      unmount: vi.fn(),
      is_mounted: vi.fn().mockReturnValue(true),
      open_buffer: vi.fn(),
      close_buffer: vi.fn(),
      get_position: vi.fn().mockReturnValue({
        scroll_fraction: 0,
        cursor: null,
        cursor_offset: 0,
        markdown_cursor_offset: 0,
      }),
      scroll_to_heading_fragment: vi.fn(),
      scroll_to_line: vi.fn(),
    },
    clipboard: {},
    shell: {
      open_url: vi.fn().mockResolvedValue(undefined),
      open_path: vi.fn().mockResolvedValue(undefined),
    },
    tab: {
      load_tabs: vi.fn().mockResolvedValue(null),
      restore_tabs: vi.fn().mockResolvedValue(undefined),
      persist_tabs: vi.fn().mockResolvedValue(undefined),
    },
    git: {},
    hotkey: {},
    theme: {},
  };

  register_note_actions({
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });

  register_document_actions({
    registry,
    stores,
    document_service: services.document as never,
    document_store: new DocumentStore(),
    canvas_store: new CanvasStore(),
    services: services as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });

  const reveal_in_file_manager = vi.fn();
  registry.register({
    id: ACTION_IDS.shell_reveal_in_file_manager,
    label: "Reveal in File Manager",
    execute: reveal_in_file_manager,
  });

  return {
    registry,
    stores,
    services,
    open_note_results,
    reveal_in_file_manager,
  };
}
