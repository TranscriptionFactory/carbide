import { vi } from "vitest";
import type { EditorPort, EditorSession } from "$lib/features/editor/ports";
import type { EditorServiceCallbacks } from "$lib/features/editor";
import { SecondaryEditorManager } from "$lib/features/tab/application/secondary_editor_manager.svelte";
import type { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { create_test_vault } from "./test_fixtures";

function create_stub_session(): EditorSession {
  return {
    destroy: vi.fn(),
    set_markdown: vi.fn(),
    get_markdown: vi.fn(() => ""),
    insert_text_at_cursor: vi.fn(),
    mark_clean: vi.fn(),
    is_dirty: vi.fn(() => false),
    focus: vi.fn(),
    open_buffer: vi.fn(),
    rename_buffer: vi.fn(),
    close_buffer: vi.fn(),
  };
}

export function create_secondary_editor_manager(
  tab_store: TabStore,
): SecondaryEditorManager {
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const editor_port: EditorPort = {
    start_session: vi.fn(() => Promise.resolve(create_stub_session())),
  };
  const callbacks: EditorServiceCallbacks = {
    on_internal_link_click: vi.fn(),
    on_external_link_click: vi.fn(),
    on_image_paste_requested: vi.fn(),
    on_file_drop_requested: vi.fn(),
  };
  return new SecondaryEditorManager(
    editor_port,
    vault_store,
    new OpStore(),
    tab_store,
    callbacks,
  );
}
