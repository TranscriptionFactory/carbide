import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import type { DocumentService } from "$lib/features/document/application/document_service";
import type { DocumentStore } from "$lib/features/document/state/document_store.svelte";
import type { CanvasStore } from "$lib/features/canvas";
import {
  detect_openable_type,
  is_note_file,
} from "$lib/features/document/domain/document_types";
import {
  supports_source_view,
  type DocumentFileType,
} from "$lib/features/document/types/document";
import {
  render_note_body_html,
  type ImageResolver,
} from "$lib/features/document/domain/note_html";
import type { NoteAssetPathResolver } from "$lib/features/document/domain/note_epub";
import { resolve_note_asset_path } from "$lib/features/document/domain/note_export_assets";
import { carbide_asset_url, carbide_file_asset_url } from "$lib/features/note";
import { parent_folder_path } from "$lib/shared/utils/path";
import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import type { EditorSettings } from "$lib/shared/types/editor_settings";
import type { PdfExportOptions } from "$lib/shared/types/pdf_export";

type DocumentOpenPayload = {
  file_path: string;
  initial_pdf_page?: number;
  initial_cfi?: string;
  initial_html_fragment?: string;
};

function normalize_initial_pdf_page(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    return undefined;
  }
  return value;
}

function parse_document_open_payload(
  payload: unknown,
): DocumentOpenPayload | null {
  if (typeof payload === "string" && payload) {
    return { file_path: payload };
  }
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const record = payload as Record<string, unknown>;
  if (typeof record.file_path !== "string" || !record.file_path) {
    return null;
  }
  const parsed: DocumentOpenPayload = {
    file_path: record.file_path,
  };
  const initial_pdf_page = normalize_initial_pdf_page(record.initial_pdf_page);
  if (initial_pdf_page !== undefined) {
    parsed.initial_pdf_page = initial_pdf_page;
  }
  if (typeof record.initial_cfi === "string" && record.initial_cfi) {
    parsed.initial_cfi = record.initial_cfi;
  }
  if (
    typeof record.initial_html_fragment === "string" &&
    record.initial_html_fragment
  ) {
    parsed.initial_html_fragment = record.initial_html_fragment;
  }
  return parsed;
}

async function fetch_as_data_uri(url: string): Promise<string | null> {
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    return await new Promise<string | null>((resolve) => {
      const reader = new FileReader();
      reader.onerror = () => {
        resolve(null);
      };
      reader.onload = () => {
        resolve(typeof reader.result === "string" ? reader.result : null);
      };
      reader.readAsDataURL(blob);
    });
  } catch {
    return null;
  }
}

function build_inline_image_resolver(
  vault_id: string,
  note_path: string,
): ImageResolver {
  return async (src, kind) => {
    if (/^data:/i.test(src)) return src;
    if (/^https?:\/\//i.test(src)) return fetch_as_data_uri(src);
    if (src.startsWith("/")) {
      return fetch_as_data_uri(carbide_file_asset_url(src));
    }
    const asset_path = resolve_note_asset_path(note_path, src, kind);
    if (!asset_path) return null;
    return fetch_as_data_uri(carbide_asset_url(vault_id, asset_path));
  };
}

type NoteExportTarget = {
  title: string;
  markdown: string;
  note_path: string;
  image_resolver: ImageResolver | undefined;
};

async function run_export(
  label: string,
  export_note: () => Promise<void>,
): Promise<void> {
  try {
    await export_note();
  } catch (error) {
    toast_error(`Couldn't export as ${label}`, error);
  }
}

export function register_document_actions(
  input: ActionRegistrationInput & {
    document_service: DocumentService;
    document_store: DocumentStore;
    canvas_store: CanvasStore;
  },
) {
  const {
    registry,
    stores,
    services,
    document_service,
    document_store,
    canvas_store,
  } = input;

  registry.register({
    id: ACTION_IDS.document_open,
    label: "Open Document",
    execute: async (...args: unknown[]) => {
      const parsed = parse_document_open_payload(args[0]);
      if (!parsed) return;
      const {
        file_path,
        initial_pdf_page,
        initial_cfi,
        initial_html_fragment,
      } = parsed;
      const vault_id = stores.vault.vault?.id;
      if (!vault_id) return;

      const last_slash = file_path.lastIndexOf("/");
      const filename =
        last_slash >= 0 ? file_path.slice(last_slash + 1) : file_path;
      const file_type = detect_openable_type(filename);
      if (!file_type) {
        if (!is_note_file(filename)) {
          toast_error(`Couldn't open ${filename}`, "It is not a text file");
        }
        return;
      }

      if (file_type === "canvas" || file_type === "excalidraw") {
        await registry.execute(ACTION_IDS.canvas_open, file_path);
        return;
      }

      services.note.keep_unsaved_open_note();
      const tab = stores.tab.open_document_tab(file_path, filename, file_type);
      await document_service.open_document(
        tab.id,
        file_path,
        file_type,
        initial_pdf_page,
        initial_cfi,
        initial_html_fragment,
      );
    },
  });

  registry.register({
    id: ACTION_IDS.document_create_spreadsheet,
    label: "New Spreadsheet",
    execute: async (...args: unknown[]) => {
      const folder_path =
        typeof args[0] === "string" ? args[0] : stores.ui.selected_folder_path;
      const file_path = await document_service.create_spreadsheet(folder_path);
      if (!file_path) return;
      await registry.execute(ACTION_IDS.document_open, file_path);
      await registry.execute(ACTION_IDS.document_set_sheet_edit, true);
    },
  });

  registry.register({
    id: ACTION_IDS.document_save_reading_position,
    label: "Save Reading Position",
    execute: async (...args: unknown[]) => {
      const payload = args[0];
      if (!payload || typeof payload !== "object") return;
      const { tab_id, cfi } = payload as { tab_id?: unknown; cfi?: unknown };
      if (typeof tab_id !== "string" || typeof cfi !== "string") return;
      await document_service.save_reading_position(tab_id, cfi);
    },
  });

  registry.register({
    id: ACTION_IDS.document_save,
    label: "Save Document",
    execute: async () => {
      const active_tab = stores.tab.active_tab;
      if (!active_tab || active_tab.kind !== "document") return;
      if (canvas_store.get_state(active_tab.id)) {
        await registry.execute(ACTION_IDS.canvas_save, active_tab.id);
        return;
      }
      await document_service.save(active_tab.id);
      stores.tab.set_dirty(
        active_tab.id,
        document_store.get_content_state(active_tab.id)?.is_dirty ?? false,
      );
    },
  });

  registry.register({
    id: ACTION_IDS.document_close,
    label: "Close Document",
    execute: (...args: unknown[]) => {
      const tab_id = args[0] as string;
      document_service.close_document(tab_id);
    },
  });

  registry.register({
    id: ACTION_IDS.document_toggle_source,
    label: "Toggle Source View",
    execute: async () => {
      const active_tab = stores.tab.active_tab;
      if (!active_tab || active_tab.kind !== "document") return;
      const viewer = document_store.get_viewer_state(active_tab.id);
      if (viewer?.file_type === "html") {
        document_store.cycle_html_view_mode(active_tab.id);
        return;
      }
      await registry.execute(
        ACTION_IDS.document_set_source_view,
        !viewer?.source_view,
      );
    },
  });

  async function enter_drawing_source_view(
    tab_id: string,
    file_path: string,
    file_type: DocumentFileType,
  ): Promise<void> {
    const can_enter = () =>
      file_type !== "canvas" ||
      (canvas_store.get_state(tab_id)?.status !== "restoring" &&
        canvas_store.watched_board !== undefined &&
        !canvas_store.watches(stores.vault.vault?.id ?? "", file_path));
    if (!can_enter() || document_store.get_viewer_state(tab_id)?.source_view)
      return;
    if (canvas_store.get_state(tab_id)?.is_dirty) {
      await registry.execute(ACTION_IDS.canvas_save, tab_id);
      if (canvas_store.get_state(tab_id)?.is_dirty) return;
    }
    const draft = canvas_store.get_state(tab_id)?.board?.document;
    await document_service.open_document(tab_id, file_path, file_type);
    if (
      !can_enter() ||
      canvas_store.get_state(tab_id)?.board?.document !== draft
    ) {
      document_service.close_document(tab_id);
      return;
    }
    document_store.set_source_view(tab_id, true);
    await registry.execute(ACTION_IDS.canvas_close, tab_id);
  }

  async function exit_drawing_source_view(
    tab_id: string,
    file_path: string,
  ): Promise<void> {
    if (!document_store.get_viewer_state(tab_id)?.source_view) return;
    if (document_store.get_content_state(tab_id)?.is_dirty) {
      await document_service.save(tab_id);
      if (document_store.get_content_state(tab_id)?.is_dirty) return;
      stores.tab.set_dirty(tab_id, false);
    }
    document_service.close_document(tab_id);
    await registry.execute(ACTION_IDS.canvas_open, file_path);
  }

  registry.register({
    id: ACTION_IDS.document_set_source_view,
    label: "Set Source View",
    execute: async (...args: unknown[]) => {
      const source_view = args[0];
      if (typeof source_view !== "boolean") return;
      const active_tab = stores.tab.active_tab;
      if (!active_tab || active_tab.kind !== "document") return;
      const file_type = active_tab.file_type as DocumentFileType;
      if (!supports_source_view(file_type)) return;

      if (file_type === "canvas" || file_type === "excalidraw") {
        await (source_view
          ? enter_drawing_source_view(
              active_tab.id,
              active_tab.file_path,
              file_type,
            )
          : exit_drawing_source_view(active_tab.id, active_tab.file_path));
        return;
      }
      document_store.set_source_view(active_tab.id, source_view);
    },
  });

  registry.register({
    id: ACTION_IDS.document_set_sheet_edit,
    label: "Set Spreadsheet Editing",
    execute: (...args: unknown[]) => {
      const sheet_edit = args[0];
      if (typeof sheet_edit !== "boolean") return;
      const active_tab = stores.tab.active_tab;
      if (!active_tab || active_tab.kind !== "document") return;
      document_store.set_sheet_edit(active_tab.id, sheet_edit);
    },
  });

  function export_target(): NoteExportTarget | null {
    const active_tab = stores.tab.active_tab;
    if (!active_tab || active_tab.kind !== "note") return null;
    const open_note = stores.editor.open_note;
    if (!open_note) return null;
    return {
      title: open_note.meta.title || open_note.meta.name,
      markdown: open_note.markdown,
      note_path: open_note.meta.path,
      image_resolver: stores.vault.vault?.id
        ? build_inline_image_resolver(
            stores.vault.vault.id,
            open_note.meta.path,
          )
        : undefined,
    };
  }

  function close_pdf_export_dialog() {
    stores.ui.pdf_export_dialog = {
      ...stores.ui.pdf_export_dialog,
      open: false,
    };
  }

  async function remember_pdf_export_options(options: PdfExportOptions) {
    const updated: EditorSettings = {
      ...stores.ui.editor_settings,
      pdf_export: options,
    };
    const result = await services.settings.save_settings(updated);
    if (result.status === "success") {
      stores.ui.set_editor_settings(updated);
    }
  }

  registry.register({
    id: ACTION_IDS.document_export_pdf,
    when: () => stores.tab.active_tab?.kind === "note",
    label: "Export as PDF",
    execute: () => {
      if (!export_target()) return;
      stores.ui.pdf_export_dialog = {
        open: true,
        options: { ...stores.ui.editor_settings.pdf_export },
      };
    },
  });

  registry.register({
    id: ACTION_IDS.document_export_pdf_cancel,
    label: "Cancel PDF Export",
    execute: () => {
      close_pdf_export_dialog();
    },
  });

  registry.register({
    id: ACTION_IDS.document_export_pdf_confirm,
    label: "Confirm PDF Export",
    execute: async () => {
      const options = { ...stores.ui.pdf_export_dialog.options };
      close_pdf_export_dialog();
      const target = export_target();
      if (!target) return;
      void remember_pdf_export_options(options);
      await run_export("PDF", () =>
        document_service.export_note_pdf(
          target.title,
          target.markdown,
          options,
          target.image_resolver,
        ),
      );
    },
  });

  registry.register({
    id: ACTION_IDS.document_export_html,
    when: () => stores.tab.active_tab?.kind === "note",
    label: "Export as HTML",
    execute: async () => {
      const target = export_target();
      if (!target) return;
      await run_export("HTML", () =>
        document_service.export_note_html(
          target.title,
          target.markdown,
          target.image_resolver,
        ),
      );
    },
  });

  registry.register({
    id: ACTION_IDS.document_export_epub,
    when: () => stores.tab.active_tab?.kind === "note",
    label: "Export as EPUB",
    execute: async () => {
      const target = export_target();
      if (!target) return;
      const resolve_asset_path: NoteAssetPathResolver = (src, kind) =>
        resolve_note_asset_path(target.note_path, src, kind);
      await run_export("EPUB", () =>
        document_service.export_note_epub(
          target.title,
          target.markdown,
          resolve_asset_path,
        ),
      );
    },
  });

  registry.register({
    id: ACTION_IDS.note_copy_html,
    when: () => stores.tab.active_tab?.kind === "note",
    label: "Copy as HTML",
    execute: async () => {
      const target = export_target();
      if (!target) return;
      const html = await render_note_body_html(target.title, target.markdown, {
        ...(target.image_resolver
          ? { image_resolver: target.image_resolver }
          : {}),
      });
      await services.clipboard.copy_rich({ html, text: target.markdown });
    },
  });

  registry.register({
    id: ACTION_IDS.document_clear_provenance,
    label: "Clear HTML Artifact Provenance",
    execute: async () => {
      const active_tab = stores.tab.active_tab;
      if (!active_tab || active_tab.kind !== "document") return;
      const viewer = document_store.get_viewer_state(active_tab.id);
      if (!viewer || viewer.file_type !== "html") return;
      await document_service.clear_provenance(viewer.file_path);
    },
  });

  registry.register({
    id: ACTION_IDS.document_paste_html_artifact,
    label: "Paste Clipboard HTML as Artifact",
    execute: async () => {
      const open_note = services.editor.focused_editor().get_open_note();
      if (!open_note) {
        toast.error("Open a note before pasting an HTML artifact");
        return;
      }
      let html = "";
      try {
        const items = await navigator.clipboard.read();
        for (const item of items) {
          if (item.types.includes("text/html")) {
            const blob = await item.getType("text/html");
            html = (await blob.text()).trim();
            break;
          }
        }
      } catch (e) {
        toast_error("Couldn't read the clipboard", e);
        return;
      }
      if (!html) {
        toast.error("No HTML found in clipboard");
        return;
      }
      const folder = parent_folder_path(open_note.meta.path);
      const result = await document_service.save_html_artifact(folder, html);
      if (!result) {
        toast.error("Failed to save HTML artifact");
        return;
      }
      const wiki_target = result.html_path.split("/").pop() ?? result.html_path;
      services.editor.insert_text(`![[${wiki_target}]]`, open_note.meta.id);
      toast.success(`Saved ${wiki_target}`);
    },
  });
}
