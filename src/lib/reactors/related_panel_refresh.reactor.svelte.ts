import type { EditorStore } from "$lib/features/editor";
import type { UIStore } from "$lib/app";
import type { LinksService } from "$lib/features/links";
import type { MetadataStore } from "$lib/features/metadata";
import type { NotesStore } from "$lib/features/note";
import type { SearchStore } from "$lib/features/search";
import type { VaultStore } from "$lib/features/vault";
import { parent_folder_path } from "$lib/shared/utils/path";
import { create_debounced_task_controller } from "$lib/reactors/debounced_task";

const DEBOUNCE_MS = 300;

export function create_related_panel_refresh_reactor(
  editor_store: EditorStore,
  ui_store: UIStore,
  metadata_store: MetadataStore,
  links_service: LinksService,
  vault_store: VaultStore,
  search_store: SearchStore,
  notes_store: NotesStore,
): () => void {
  let last_key: string | null = null;

  const debounced = create_debounced_task_controller<{
    note_path: string;
    limit: number;
    threshold: number;
    include_linked_sources: boolean;
    tags: string[];
  }>({
    run: ({ note_path, limit, threshold, include_linked_sources, tags }) => {
      void links_service.load_suggested_links(
        note_path,
        limit,
        threshold,
        include_linked_sources,
      );
      void links_service.load_related_context(note_path, tags);
    },
  });

  const folder_notes = create_debounced_task_controller<string>({
    run: (folder) => {
      void links_service.load_folder_notes(folder);
    },
  });

  return $effect.root(() => {
    const note_path = $derived(editor_store.open_note?.meta.path);

    $effect(() => {
      if (
        !note_path ||
        !vault_store.active_vault_id ||
        !vault_store.is_vault_mode ||
        !ui_store.is_view_visible("related")
      ) {
        folder_notes.cancel();
        return;
      }

      void search_store.index_completions;
      void notes_store.notes;

      folder_notes.schedule(parent_folder_path(note_path), DEBOUNCE_MS);
    });

    $effect(() => {
      const note_path = editor_store.open_note?.meta.path ?? null;
      const panel_open = ui_store.is_view_visible("related");
      const limit = ui_store.editor_settings.semantic_suggested_links_limit;
      const threshold = ui_store.editor_settings.semantic_similarity_threshold;
      const include_linked_sources =
        ui_store.editor_settings.reference_include_sources_in_search;
      const tags = metadata_store.tags.map((t) => t.tag);

      if (!note_path || !panel_open) {
        if (!note_path) {
          last_key = null;
          debounced.cancel();
          links_service.clear_suggested_links();
          links_service.clear_related();
        }
        return;
      }

      const key = `${note_path}\n${tags.join(",")}\n${String(include_linked_sources)}`;
      if (key !== last_key) {
        last_key = key;
        debounced.schedule(
          { note_path, limit, threshold, include_linked_sources, tags },
          DEBOUNCE_MS,
        );
      }
    });

    return () => {
      folder_notes.cancel();
    };
  });
}
