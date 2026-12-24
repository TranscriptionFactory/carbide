import type { UIStore } from "$lib/app";
import type { DocumentFileType, DocumentService } from "$lib/features/document";
import type { Tab, TabStore } from "$lib/features/tab";

type DocumentTab = Extract<Tab, { kind: "document" }>;

// The canvas opens the file of a board or a drawing. A restored tab of a
// different type has no viewer until this opens its file.
function show_document(service: DocumentService, tab: DocumentTab) {
  const file_type = tab.file_type as DocumentFileType;
  return file_type === "canvas" || file_type === "excalidraw"
    ? service.ensure_content(tab.id)
    : service.open_document(tab.id, tab.file_path, file_type);
}

export function create_document_cache_reactor(
  tab_store: TabStore,
  ui_store: UIStore,
  document_service: DocumentService,
): () => void {
  let last_active_document_id: string | null = null;

  return $effect.root(() => {
    $effect(() => {
      document_service.set_inactive_content_limit(
        ui_store.editor_settings.document_inactive_cache_limit,
      );
    });

    $effect(() => {
      const tabs = tab_store.tabs;
      const active_tab = tab_store.active_tab;
      const active_document =
        active_tab?.kind === "document" ? active_tab : null;
      const active_document_id = active_document?.id ?? null;
      const open_document_ids = tabs
        .filter((tab) => tab.kind === "document")
        .map((tab) => tab.id);

      document_service.sync_open_tabs(active_document_id, open_document_ids);

      if (active_document && active_document.id !== last_active_document_id) {
        last_active_document_id = active_document.id;
        void show_document(document_service, active_document);
        return;
      }

      if (!active_document_id) {
        last_active_document_id = null;
      }
    });
  });
}
