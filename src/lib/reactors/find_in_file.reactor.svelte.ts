import { untrack } from "svelte";
import type { UIStore } from "$lib/app";
import type { EditorStore, EditorService } from "$lib/features/editor";
import type { SearchStore } from "$lib/features/search";
import type { TabStore } from "$lib/features/tab";
import type { DocumentService } from "$lib/features/document";

export function create_find_in_file_reactor(
  ui_store: UIStore,
  editor_store: EditorStore,
  editor_service: EditorService,
  search_store: SearchStore,
  tab_store?: TabStore,
  document_service?: DocumentService,
): () => void {
  return $effect.root(() => {
    const is_document_tab = $derived(
      tab_store?.active_tab?.kind === "document" && !!document_service,
    );
    const searches_source = $derived(
      !is_document_tab &&
        editor_store.editor_mode === "source" &&
        !editor_store.split_view,
    );
    // Source offsets and visual positions are different coordinates, and
    // source offsets of one note mean nothing in another.
    const position_space = $derived(
      searches_source
        ? `source:${editor_store.open_note?.meta.id ?? ""}`
        : "session",
    );
    let last_position_space = untrack(() => position_space);

    $effect(() => {
      if (position_space === last_position_space) return;
      last_position_space = position_space;
      ui_store.find_in_file.selected_match_index = 0;
      ui_store.find_in_file.scope = "document";
      ui_store.find_in_file.scope_range = null;
    });

    $effect(() => {
      const {
        open,
        query,
        selected_match_index,
        case_sensitive,
        whole_word,
        scope,
      } = ui_store.find_in_file;
      const _session_rev = editor_store.session_revision;
      const _position_space = position_space;
      const target =
        is_document_tab && document_service ? document_service : editor_service;

      // The plugin re-maps the scope range through every document change and
      // reports the result back here; reading the mirror untracked keeps that
      // write from re-running this effect and re-scrolling on every keystroke.
      const scope_range = untrack(() => ui_store.find_in_file.scope_range);
      // The range goes down even when the scope is off, so the plugin keeps
      // mapping it. `scope` alone decides whether it constrains matching.
      const options = scope_range
        ? { case_sensitive, whole_word, scope, range: scope_range }
        : { case_sensitive, whole_word, scope };

      if (!open || !query) {
        untrack(() => target.update_find_state("", 0, options));
        search_store.set_find_match_count(0);
        return;
      }

      // Selecting a match in the source editor reads and writes the editor
      // store; tracking that would re-run this effect on every keystroke.
      const count = untrack(() =>
        target.update_find_state(
          query,
          selected_match_index,
          options,
          // The plugin re-scans on every document change; without this channel
          // the count would only refresh when the find bar itself changed.
          (update) => {
            search_store.set_find_match_count(update.match_count);
            if (
              update.selected_index !==
              ui_store.find_in_file.selected_match_index
            ) {
              ui_store.find_in_file.selected_match_index =
                update.selected_index;
            }
            if (update.range) {
              ui_store.find_in_file.scope_range = update.range;
            } else if (ui_store.find_in_file.scope_range) {
              // The captured passage was edited away. Drop it whichever scope is
              // active: leaving it would let a later toggle re-arm a range whose
              // positions now point at text the user never selected.
              ui_store.find_in_file.scope_range = null;
              ui_store.find_in_file.scope = "document";
            }
          },
        ),
      );
      search_store.set_find_match_count(count);
    });

    $effect(() => {
      if (!searches_source) return;
      const { open, query } = ui_store.find_in_file;
      if (!open || !query) return;
      // The source editor reports its mount and each edit through these.
      const _cursor = editor_store.cursor;
      const _open_note = editor_store.open_note;
      untrack(() => {
        editor_service.refresh_source_find();
      });
    });
  });
}
