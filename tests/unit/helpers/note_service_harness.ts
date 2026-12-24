import { vi } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import type { EditorService } from "$lib/features/editor/application/editor_service";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { NoteService } from "$lib/features/note/application/note_service";
import type { AssetsPort } from "$lib/features/note/ports";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { create_mock_index_port, create_mock_notes_port } from "./mock_ports";
import { create_test_vault } from "./test_fixtures";

export function create_note_service_harness() {
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const notes_store = new NotesStore();
  const editor_store = new EditorStore();
  const notes_port = create_mock_notes_port();
  const editor_service = {
    flush: vi.fn().mockReturnValue(null),
    mark_clean: vi.fn(),
    rename_buffer: vi.fn(),
    sync_visual_from_markdown_undoable: vi.fn(),
  };
  const service = new NoteService(
    notes_port,
    create_mock_index_port(),
    {} as AssetsPort,
    vault_store,
    notes_store,
    editor_store,
    new OpStore(),
    editor_service as unknown as EditorService,
    () => 1,
  );
  return { service, notes_store, editor_store, notes_port, editor_service };
}
