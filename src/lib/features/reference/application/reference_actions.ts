import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import type { EditorService } from "$lib/features/editor";
import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { ReferenceService } from "./reference_service";
import type { ReferenceStore } from "../state/reference_store.svelte";
import { sync_reference_to_markdown } from "../domain/frontmatter_sync";

export function register_reference_actions(input: {
  registry: ActionRegistry;
  reference_service: ReferenceService;
  reference_store: ReferenceStore;
  editor_service: EditorService;
  ui_store: UIStore;
}) {
  const {
    registry,
    reference_service,
    reference_store,
    editor_service,
    ui_store,
  } = input;

  registry.register({
    id: "reference.load_library",
    label: "References: Load Library",
    execute: async () => {
      await reference_service.load_library();
    },
  });

  registry.register({
    id: "reference.search_library",
    label: "References: Search Library",
    execute: async (query: unknown) => {
      if (typeof query !== "string") return;
      reference_service.search_library(query);
    },
  });

  registry.register({
    id: "reference.remove_reference",
    label: "References: Remove Reference",
    execute: async (citekey: unknown) => {
      if (typeof citekey !== "string") return;
      await reference_service.remove_reference(citekey);
    },
  });

  registry.register({
    id: "reference.toggle_citekey",
    label: "References: Toggle Citekey Selection",
    execute: async (citekey: unknown) => {
      if (typeof citekey !== "string") return;
      reference_store.toggle_citekey(citekey);
    },
  });

  registry.register({
    id: "reference.clear_selection",
    label: "References: Clear Selection",
    execute: async () => {
      reference_store.set_selected_citekeys([]);
    },
  });

  registry.register({
    id: "reference.import_bibtex",
    label: "References: Import BibTeX",
    execute: async (bibtex: unknown) => {
      if (typeof bibtex !== "string") return;
      await reference_service.import_bibtex(bibtex);
    },
  });

  registry.register({
    id: "reference.import_ris",
    label: "References: Import RIS",
    execute: async (ris: unknown) => {
      if (typeof ris !== "string") return;
      await reference_service.import_ris(ris);
    },
  });

  registry.register({
    id: "reference.lookup_doi",
    label: "References: Lookup DOI",
    execute: async (doi: unknown) => {
      if (typeof doi !== "string") return;
      await reference_service.lookup_doi(doi);
    },
  });

  registry.register({
    id: "reference.render_bibliography",
    label: "References: Render Bibliography",
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object") return;
      const { citekeys, style } = args as {
        citekeys: string[];
        style: string;
      };
      if (!Array.isArray(citekeys) || typeof style !== "string") return;
      await reference_service.render_bibliography(citekeys, style);
    },
  });

  registry.register({
    id: "reference.test_extension_connection",
    label: "References: Test Extension Connection",
    execute: async (ext_id: unknown) => {
      if (typeof ext_id !== "string") return;
      await reference_service.test_extension_connection(ext_id);
    },
  });

  registry.register({
    id: "reference.search_extension",
    label: "References: Search Extension",
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object") return;
      const { ext_id, query } = args as { ext_id: string; query: string };
      if (typeof ext_id !== "string" || typeof query !== "string") return;
      await reference_service.search_extension(ext_id, query);
    },
  });

  registry.register({
    id: "reference.import_from_extension",
    label: "References: Import from Extension",
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object") return;
      const { ext_id, citekeys } = args as {
        ext_id: string;
        citekeys: string[];
      };
      if (typeof ext_id !== "string" || !Array.isArray(citekeys)) return;
      await reference_service.import_from_extension(ext_id, citekeys);
    },
  });

  registry.register({
    id: "reference.insert_citation",
    label: "References: Insert Citation",
    execute: async (citekey: unknown) => {
      if (typeof citekey !== "string") return;
      const item = await reference_service.ensure_in_library(citekey);
      if (!item) return;
      const editor = editor_service.focused_editor();
      editor.insert_text(`[@${citekey}]`);
      const markdown = editor.get_live_markdown();
      if (markdown) {
        const updated = sync_reference_to_markdown(markdown, item);
        if (updated !== markdown) {
          editor.replace_markdown_undoable(updated);
        }
      }
    },
  });

  registry.register({
    id: "reference.sync_annotations",
    label: "References: Sync Annotations",
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object") return;
      const { ext_id, citekey } = args as { ext_id: string; citekey: string };
      if (typeof ext_id !== "string" || typeof citekey !== "string") return;
      await reference_service.sync_annotations(ext_id, citekey);
    },
  });

  registry.register({
    id: "reference.export_bibliography_html",
    label: "References: Export Bibliography as HTML",
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object") return;
      const { citekeys, style } = args as {
        citekeys: string[];
        style: string;
      };
      if (!Array.isArray(citekeys) || typeof style !== "string") return;
      await reference_service.export_bibliography_html(citekeys, style);
    },
  });

  registry.register({
    id: "reference.export_bibtex",
    label: "References: Export as BibTeX",
    execute: async (citekeys: unknown) => {
      if (!Array.isArray(citekeys)) return;
      await reference_service.export_bibtex(citekeys as string[]);
    },
  });

  registry.register({
    id: "reference.export_ris",
    label: "References: Export as RIS",
    execute: async (citekeys: unknown) => {
      if (!Array.isArray(citekeys)) return;
      await reference_service.export_ris(citekeys as string[]);
    },
  });

  registry.register({
    id: "reference.open_picker",
    label: "References: Open Citation Picker",
    execute: async () => {
      ui_store.show_view("references");
    },
  });

  // Linked source actions
  registry.register({
    id: "reference.add_linked_source",
    label: "References: Add Linked Source Folder",
    execute: async () => {
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        directory: true,
        title: "Select folder to link",
      });
      if (!selected || typeof selected !== "string") return;
      const name = selected.split("/").pop() ?? selected;
      await reference_service.add_linked_source(selected, name);
    },
  });

  registry.register({
    id: "reference.remove_linked_source",
    label: "References: Remove Linked Source",
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object") return;
      const { id, remove_references } = args as {
        id: string;
        remove_references: boolean;
      };
      if (typeof id !== "string") return;
      await reference_service.remove_linked_source(
        id,
        remove_references ?? true,
      );
    },
  });

  registry.register({
    id: "reference.scan_linked_source",
    label: "References: Rescan Linked Source",
    execute: async (source_id: unknown) => {
      if (typeof source_id !== "string") return;
      await reference_service.scan_linked_source(source_id);
    },
  });

  registry.register({
    id: "reference.scan_all_linked_sources",
    label: "References: Rescan All Linked Sources",
    execute: async () => {
      for (const source of reference_store.linked_sources) {
        if (source.enabled) {
          void reference_service.scan_linked_source(source.id);
        }
      }
    },
  });

  registry.register({
    id: "reference.refresh_linked_sources",
    label: "References: Refresh Linked Sources",
    execute: async () => {
      await reference_service.verify_linked_sources();
      await reference_service.rescan_all_enabled_sources();
    },
  });

  registry.register({
    id: "reference.toggle_linked_source",
    label: "References: Toggle Linked Source",
    execute: async (source_id: unknown) => {
      if (typeof source_id !== "string") return;
      await reference_service.toggle_linked_source(source_id);
    },
  });

  registry.register({
    id: "reference.relocate_linked_source",
    label: "References: Relocate Missing Source",
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object") return;
      const { id } = args as { id: string };
      if (typeof id !== "string") return;
      const { open } = await import("@tauri-apps/plugin-dialog");
      const selected = await open({
        directory: true,
        title: "Select new location for linked source",
      });
      if (!selected || typeof selected !== "string") return;
      await reference_service.relocate_linked_source(id, selected);
    },
  });

  registry.register({
    id: "reference.delete_linked_source_data",
    label: "References: Delete Missing Source Data",
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object") return;
      const { id } = args as { id: string };
      if (typeof id !== "string") return;
      await reference_service.delete_linked_source_data(id);
    },
  });

  registry.register({
    id: "reference.import_linked_note_to_library",
    label: "References: Import Linked Note to Library",
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object") return;
      await reference_service.import_linked_note_to_library(
        args as Parameters<
          typeof reference_service.import_linked_note_to_library
        >[0],
      );
    },
  });

  registry.register({
    id: "reference.import_linked_source_to_library",
    label: "References: Import Linked Source to Library",
    execute: async (args: unknown) => {
      if (!args || typeof args !== "object") return;
      const { source_id } = args as { source_id: string };
      if (typeof source_id !== "string") return;
      await reference_service.import_linked_source_to_library(source_id);
    },
  });
}
