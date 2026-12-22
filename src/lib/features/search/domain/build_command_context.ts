import type { CommandContext } from "$lib/features/search/types/command_context";
import {
  is_editable_type,
  supports_source_view,
  type DocumentFileType,
} from "$lib/features/document";
import type { EditorStore } from "$lib/features/editor";
import type { GitStore } from "$lib/features/git";
import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { TabStore } from "$lib/features/tab";
import type { VaultStore } from "$lib/features/vault";

type ContextStores = {
  editor: EditorStore;
  tab: TabStore;
  git: GitStore;
  ui: UIStore;
  vault: VaultStore;
};

export function build_command_context(stores: ContextStores): CommandContext {
  const open_note = stores.editor.open_note;
  const note_path = open_note?.meta.path ?? "";
  const active_tab = stores.tab.active_tab;

  return {
    has_open_document: active_tab?.kind === "document",
    has_open_note: open_note !== null && active_tab?.kind === "note",
    has_git_repo: stores.git.enabled,
    has_git_remote: stores.git.has_remote,
    is_split_view: stores.editor.split_view,
    is_read_only: stores.editor.editor_mode === "read_only",
    is_pane_split: stores.tab.is_split,
    pane_tab_count: stores.tab.pane_tabs(stores.tab.active_pane).length,
    has_closed_tabs: stores.tab.closed_tab_history.length > 0,
    has_selection:
      stores.editor.selection !== null &&
      stores.editor.selection.text.trim().length > 0,
    is_canvas_file: note_path.endsWith(".canvas"),
    is_excalidraw_file: note_path.endsWith(".excalidraw"),
    is_html_document:
      active_tab?.kind === "document" && active_tab.file_type === "html",
    has_source_view:
      active_tab?.kind === "document" &&
      supports_source_view(active_tab.file_type as DocumentFileType),
    is_editable_document:
      active_tab?.kind === "document" &&
      is_editable_type(active_tab.file_type as DocumentFileType),
    is_vault_mode: stores.vault.is_vault_mode,
  };
}
