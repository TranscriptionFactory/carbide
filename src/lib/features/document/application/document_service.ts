import { detect_file_type } from "$lib/features/document/domain/document_types";
import type {
  DocumentPort,
  DocumentEditorController,
  DocumentFindOptions,
  DocumentFindResult,
  NoteExportPort,
  ReadingPositionPort,
  TrustEntry,
  TrustLevel,
  TrustScope,
  TrustedHtmlPort,
} from "$lib/features/document/ports";
import type { DocumentStore } from "$lib/features/document/state/document_store.svelte";
import type { DocumentContentState } from "$lib/features/document/state/document_store.svelte";
import {
  is_editable_type,
  reloads_from_disk,
  type DocumentFileType,
} from "$lib/features/document/types/document";
import type { VaultStore } from "$lib/features/vault";
import {
  note_export_styles,
  render_note_body_html,
  render_note_to_html,
  type ImageResolver,
} from "$lib/features/document/domain/note_html";
import {
  create_epub_image_collector,
  type NoteAssetPathResolver,
} from "$lib/features/document/domain/note_epub";
import { to_xhtml_document } from "$lib/shared/html";
import { error_message } from "$lib/shared/utils/error_message";
import {
  path_after_moves,
  type IsStoredPath,
  paths_equal_ignore_case,
  type PathMove,
} from "$lib/shared/utils/path";
import {
  pdf_page_dimensions,
  type PdfExportOptions,
} from "$lib/shared/types/pdf_export";
import {
  build_clipboard_provenance,
  derive_artifact_filename,
  join_vault_path,
  parse_provenance,
  provenance_sidecar_path,
  serialize_provenance,
  type ArtifactProvenance,
} from "$lib/features/document/domain/html_artifact_paste";

const DEFAULT_INACTIVE_CONTENT_LIMIT = 3;
const MAX_SPREADSHEET_NAME_ATTEMPTS = 1000;

export type DocumentAiContext = {
  tab_id: string;
  file_path: string;
  file_title: string;
  content: string;
};

function needs_text_content(file_type: DocumentFileType): boolean {
  return (
    file_type === "text" ||
    file_type === "html" ||
    file_type === "csv" ||
    file_type === "canvas" ||
    file_type === "excalidraw"
  );
}

function is_missing_file_error(error: unknown): boolean {
  return /not found|no such file|os error [23]\b/i.test(error_message(error));
}

function derive_document_title(file_path: string): string {
  const basename = file_path.split("/").pop() ?? file_path;
  const dot_index = basename.lastIndexOf(".");
  const without_ext = dot_index > 0 ? basename.slice(0, dot_index) : basename;
  return without_ext || basename;
}

export class DocumentService {
  private editor_controller: DocumentEditorController | null = null;

  constructor(
    private readonly document_port: DocumentPort,
    private readonly vault_store: VaultStore,
    private readonly document_store: DocumentStore,
    private readonly now_ms: () => number = () => Date.now(),
    private readonly inactive_content_limit = DEFAULT_INACTIVE_CONTENT_LIMIT,
    private readonly note_export_port?: NoteExportPort,
    private readonly trusted_html_port?: TrustedHtmlPort,
    private readonly reading_position_port?: ReadingPositionPort,
    private readonly on_file_written?: (path: string) => void,
  ) {
    this.document_store.set_inactive_content_limit(inactive_content_limit);
  }

  register_editor_controller(
    controller: DocumentEditorController | null,
  ): void {
    this.editor_controller = controller;
  }

  request_html_outline_heading(tab_id: string, id: string): void {
    this.document_store.request_html_outline_heading(tab_id, id);
  }

  get_selection_range() {
    return this.editor_controller?.get_selection_range() ?? null;
  }

  update_find_state(
    query: string,
    selected_index: number,
    options: DocumentFindOptions,
    on_matches_change?: Parameters<
      DocumentEditorController["update_find_state"]
    >[3],
  ): number {
    return (
      this.editor_controller?.update_find_state(
        query,
        selected_index,
        options,
        on_matches_change,
      ) ?? 0
    );
  }

  replace_at_match(
    match_index: number,
    replacement: string,
  ): DocumentFindResult {
    return (
      this.editor_controller?.replace_at_match(match_index, replacement) ?? {
        match_count: 0,
        selected_index: 0,
      }
    );
  }

  replace_all_matches(replacement: string): DocumentFindResult {
    return (
      this.editor_controller?.replace_all_matches(replacement) ?? {
        match_count: 0,
        selected_index: 0,
      }
    );
  }

  async refresh_trust_level(file_path: string): Promise<TrustLevel> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id || !this.trusted_html_port) {
      this.document_store.set_trust_level(file_path, "safe");
      return "safe";
    }
    const level = await this.trusted_html_port.get_level(vault_id, file_path);
    this.document_store.set_trust_level(file_path, level);
    return level;
  }

  async list_trusted_html(): Promise<TrustEntry[]> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id || !this.trusted_html_port) return [];
    return this.trusted_html_port.list(vault_id);
  }

  async grant_trust(
    path: string,
    scope: TrustScope,
    level: TrustLevel,
  ): Promise<void> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id || !this.trusted_html_port) return;
    await this.trusted_html_port.grant(vault_id, path, scope, level);
    this.document_store.clear_trust_levels();
  }

  async revoke_trust(path: string, scope: TrustScope): Promise<void> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id || !this.trusted_html_port) return;
    await this.trusted_html_port.revoke(vault_id, path, scope);
    this.document_store.clear_trust_levels();
  }

  async request_trust_grant(file_path: string): Promise<boolean> {
    if (!this.trusted_html_port) return false;
    const folder_path = await this.trusted_html_port.parent_folder(file_path);
    return new Promise<boolean>((resolve_promise) => {
      this.document_store.open_trust_request({
        file_path,
        folder_path,
        resolve: (granted) => resolve_promise(granted),
      });
    });
  }

  async resolve_pending_trust(
    scope: TrustScope | null,
    level: TrustLevel,
  ): Promise<void> {
    const req = this.document_store.pending_trust_request;
    if (!req) return;
    if (scope === null) {
      this.document_store.close_trust_request();
      req.resolve(false);
      return;
    }
    const path = scope === "file" ? req.file_path : req.folder_path;
    await this.grant_trust(path, scope, level);
    await this.refresh_trust_level(req.file_path);
    this.document_store.close_trust_request();
    req.resolve(true);
  }

  async create_spreadsheet(folder_path: string): Promise<string | null> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return null;
    for (let n = 1; n <= MAX_SPREADSHEET_NAME_ATTEMPTS; n++) {
      const name = n === 1 ? "Untitled.csv" : `Untitled ${n}.csv`;
      const file_path = join_vault_path(folder_path, name);
      if (await this.file_exists(vault_id, file_path)) continue;
      await this.document_port.write_file(
        vault_id,
        file_path,
        "",
        undefined,
        true,
      );
      return file_path;
    }
    return null;
  }

  private async file_exists(
    vault_id: string,
    file_path: string,
  ): Promise<boolean> {
    try {
      await this.document_port.read_file(vault_id, file_path);
      return true;
    } catch (error) {
      return !is_missing_file_error(error);
    }
  }

  async save_html_artifact(
    folder_path: string,
    html: string,
    now: Date = new Date(this.now_ms()),
    provenance: ArtifactProvenance = build_clipboard_provenance(now),
  ): Promise<{ html_path: string; meta_path: string } | null> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return null;
    const { html_filename, meta_filename } = derive_artifact_filename(
      html,
      now,
    );
    const html_path = join_vault_path(folder_path, html_filename);
    const meta_path = join_vault_path(folder_path, meta_filename);
    await this.document_port.write_file(vault_id, html_path, html);
    await this.document_port.write_file(
      vault_id,
      meta_path,
      serialize_provenance(provenance),
    );
    return { html_path, meta_path };
  }

  async read_provenance(file_path: string): Promise<ArtifactProvenance | null> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return null;
    const sidecar_path = provenance_sidecar_path(file_path);
    try {
      const json = await this.document_port.read_file(vault_id, sidecar_path);
      return parse_provenance(json);
    } catch {
      return null;
    }
  }

  async refresh_provenance(
    file_path: string,
  ): Promise<ArtifactProvenance | null> {
    const provenance = await this.read_provenance(file_path);
    this.document_store.set_provenance(file_path, provenance);
    return provenance;
  }

  async clear_provenance(file_path: string): Promise<void> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return;
    const sidecar_path = provenance_sidecar_path(file_path);
    try {
      await this.document_port.delete_file(vault_id, sidecar_path);
    } catch {
      // Sidecar may not exist; clearing in-memory state is still useful.
    }
    this.document_store.set_provenance(file_path, null);
  }

  async open_document(
    tab_id: string,
    file_path: string,
    file_type: DocumentFileType,
    initial_pdf_page?: number,
    initial_cfi?: string,
    initial_html_fragment?: string,
  ): Promise<void> {
    const normalized_initial_pdf_page =
      typeof initial_pdf_page === "number" &&
      Number.isInteger(initial_pdf_page) &&
      initial_pdf_page > 0
        ? initial_pdf_page
        : undefined;
    if (!this.document_store.get_viewer_state(tab_id)) {
      const cfi =
        file_type === "epub"
          ? (initial_cfi ?? (await this.read_saved_position(file_path)))
          : null;
      if (this.document_store.get_viewer_state(tab_id)) return;
      this.document_store.set_viewer_state(tab_id, {
        tab_id,
        file_path,
        file_type,
        zoom: 1,
        scroll_top: 0,
        pdf_page: normalized_initial_pdf_page ?? 1,
        cfi,
        html_view_mode: "safe",
        source_view: false,
        sheet_edit: false,
        html_fragment:
          file_type === "html" ? (initial_html_fragment ?? null) : null,
        load_status: "idle",
        error_message: null,
      });
    } else if (file_type === "pdf" && normalized_initial_pdf_page) {
      this.document_store.update_pdf_page(tab_id, normalized_initial_pdf_page);
    }

    await this.ensure_content(tab_id);
  }

  private async read_saved_position(file_path: string): Promise<string | null> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id || !this.reading_position_port) return null;
    try {
      return await this.reading_position_port.get(vault_id, file_path);
    } catch {
      return null;
    }
  }

  async save_reading_position(tab_id: string, cfi: string): Promise<void> {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id || !this.reading_position_port) return;
    const viewer = this.document_store.get_viewer_state(tab_id);
    if (!viewer || viewer.file_type !== "epub") return;
    this.document_store.update_cfi(tab_id, cfi);
    await this.reading_position_port.set(vault_id, viewer.file_path, cfi);
  }

  async force_load_content(tab_id: string): Promise<void> {
    await this.ensure_content(tab_id, true);
  }

  async ensure_content(tab_id: string, force?: boolean): Promise<void> {
    const viewer_state = this.document_store.get_viewer_state(tab_id);
    if (!viewer_state) return;

    const existing = this.document_store.get_content_state(tab_id);
    if (!force && existing?.status === "ready") {
      this.document_store.touch_content_state(tab_id, this.now_ms());
      return;
    }
    if (existing?.status === "loading") {
      return;
    }

    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return;

    const loading_state: DocumentContentState = {
      tab_id,
      file_path: viewer_state.file_path,
      file_type: viewer_state.file_type,
      status: "loading",
      error_message: null,
      content: null,
      edited_content: null,
      is_dirty: false,
      buffer_id: null,
      line_count: null,
      asset_url: null,
      last_accessed_at: this.now_ms(),
      pdf_metadata: null,
      revision: existing?.revision ?? 0,
    };

    this.document_store.set_content_state(tab_id, loading_state);
    this.document_store.set_load_status(tab_id, "loading");
    // A tab of the next vault can have the same path, and so the same id.
    const is_current_load = () =>
      this.document_store.get_content_state(tab_id) === loading_state;

    try {
      let next_state: DocumentContentState;

      if (needs_text_content(viewer_state.file_type)) {
        const content = await this.document_port.read_file(
          vault_id,
          viewer_state.file_path,
          force,
        );

        if (!is_current_load()) return;

        next_state = {
          ...loading_state,
          status: "ready",
          content,
        };
      } else {
        next_state = {
          ...loading_state,
          status: "ready",
          asset_url: this.document_port.resolve_asset_url(
            vault_id,
            viewer_state.file_path,
          ),
        };
      }

      this.document_store.set_content_state(tab_id, {
        ...next_state,
        last_accessed_at: this.now_ms(),
      });
      this.document_store.set_load_status(tab_id, "ready");
    } catch (error) {
      if (!is_current_load()) return;
      const error_message =
        typeof error === "string"
          ? error
          : error instanceof Error
            ? error.message
            : "Failed to load document";
      this.document_store.set_content_state(tab_id, {
        ...loading_state,
        status: "error",
        error_message,
      });
      this.document_store.set_load_status(tab_id, "error", error_message);
    }
  }

  resolve_asset_url(vault_id: string, file_path: string): string {
    return this.document_port.resolve_asset_url(vault_id, file_path);
  }

  // Viewer-only probe: same editability rule as get_document_ai_context but
  // without touching document content, so reactive callers (the composer's
  // attach chip) don't recompute on every keystroke in the document.
  get_document_edit_target(
    tab_id: string,
  ): { file_path: string; file_title: string } | null {
    const viewer = this.document_store.get_viewer_state(tab_id);
    if (!viewer || !is_editable_type(viewer.file_type)) return null;
    return {
      file_path: viewer.file_path,
      file_title: derive_document_title(viewer.file_path),
    };
  }

  get_document_ai_context(tab_id: string): DocumentAiContext | null {
    const viewer = this.document_store.get_viewer_state(tab_id);
    if (!viewer || !is_editable_type(viewer.file_type)) return null;
    const content = this.document_store.get_current_content(tab_id);
    if (content === null) return null;
    return {
      tab_id,
      file_path: viewer.file_path,
      file_title: derive_document_title(viewer.file_path),
      content,
    };
  }

  apply_document_ai_output(tab_id: string, output: string): boolean {
    const viewer = this.document_store.get_viewer_state(tab_id);
    if (!viewer || !is_editable_type(viewer.file_type)) return false;
    this.document_store.set_edited_content(tab_id, output);
    return true;
  }

  async save(tab_id: string): Promise<void> {
    const content_state = this.document_store.get_content_state(tab_id);
    if (!content_state || !content_state.is_dirty) return;

    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return;

    const content = content_state.edited_content ?? content_state.content;
    if (content === null) return;

    this.on_file_written?.(content_state.file_path);
    if (content_state.file_path.endsWith(".canvas")) {
      if (content_state.content === null)
        throw new Error("Cannot save a board before reading its source");
      await this.document_port.write_file(
        vault_id,
        content_state.file_path,
        content,
        content_state.content,
      );
      const latest = this.document_store.get_content_state(tab_id);
      if (!latest || latest.file_path !== content_state.file_path) return;
      if (latest.edited_content !== content_state.edited_content) {
        this.document_store.set_content_state(tab_id, { ...latest, content });
        return;
      }
    } else {
      await this.document_port.write_file(
        vault_id,
        content_state.file_path,
        content,
      );
    }
    this.document_store.mark_clean(tab_id, content);
  }

  find_open_document(file_path: string): { tab_id: string } | null {
    for (const viewer of this.document_store.viewer_states.values()) {
      if (!paths_equal_ignore_case(viewer.file_path, file_path)) continue;
      if (!reloads_from_disk(viewer.file_type)) continue;
      const content_state = this.document_store.get_content_state(
        viewer.tab_id,
      );
      if (content_state?.status !== "ready") continue;
      return { tab_id: viewer.tab_id };
    }
    return null;
  }

  async reload_document(tab_id: string, discard_edits = false): Promise<void> {
    const before = this.document_store.get_content_state(tab_id);
    const vault_id = this.vault_store.vault?.id;
    if (!before || before.status !== "ready" || !vault_id) return;

    const content = await this.document_port.read_file(
      vault_id,
      before.file_path,
      true,
    );

    const current = this.document_store.get_content_state(tab_id);
    if (!current || current.file_path !== before.file_path) return;
    if (current.content === content && !discard_edits) return;
    if (current.is_dirty && !discard_edits) {
      this.document_store.mark_conflict(tab_id);
      return;
    }
    this.document_store.apply_reloaded_content(tab_id, content);
  }

  clear_conflict(tab_id: string): void {
    this.document_store.clear_conflict(tab_id);
  }

  async export_note_pdf(
    title: string,
    markdown: string,
    pdf: PdfExportOptions,
    image_resolver?: ImageResolver,
  ): Promise<void> {
    if (!this.note_export_port) return;
    const path = await this.note_export_port.pick_save_path(title, "pdf");
    if (path === null) return;
    const html = await this.render_note_document(
      title,
      markdown,
      image_resolver,
      pdf,
    );
    await this.note_export_port.export_html_to_pdf(
      html,
      path,
      pdf_page_dimensions(pdf),
    );
  }

  async export_note_html(
    title: string,
    markdown: string,
    image_resolver?: ImageResolver,
  ): Promise<void> {
    if (!this.note_export_port) return;
    const path = await this.note_export_port.pick_save_path(title, "html");
    if (path === null) return;
    const html = await this.render_note_document(
      title,
      markdown,
      image_resolver,
    );
    await this.note_export_port.write_html(html, path);
  }

  async export_note_epub(
    title: string,
    markdown: string,
    resolve_asset_path: NoteAssetPathResolver,
  ): Promise<void> {
    const vault_id = this.vault_store.vault?.id;
    if (!this.note_export_port || !vault_id) return;
    const path = await this.note_export_port.pick_save_path(title, "epub");
    if (path === null) return;

    const { image_resolver, images } =
      create_epub_image_collector(resolve_asset_path);
    const body_html = await render_note_body_html(title, markdown, {
      image_resolver,
    });

    await this.note_export_port.write_epub(
      vault_id,
      {
        title,
        source_url: null,
        created_at: new Date(this.now_ms()).toISOString(),
        xhtml: to_xhtml_document(title, body_html, {
          stylesheet_href: "style.css",
        }),
        css: await note_export_styles(),
        images,
      },
      path,
    );
  }

  private render_note_document(
    title: string,
    markdown: string,
    image_resolver?: ImageResolver,
    pdf?: PdfExportOptions,
  ): Promise<string> {
    return render_note_to_html(title, markdown, {
      ...(image_resolver ? { image_resolver } : {}),
      ...(pdf ? { pdf } : {}),
    });
  }

  follow_moves(moves: readonly PathMove[], is_stored: IsStoredPath): void {
    for (const { file_path } of [
      ...this.document_store.viewer_states.values(),
    ]) {
      const new_path = path_after_moves(file_path, moves, is_stored);
      if (new_path !== file_path) this.rename_document(file_path, new_path);
    }
  }

  rename_document(old_path: string, new_path: string): void {
    const vault_id = this.vault_store.vault?.id;
    if (!vault_id) return;
    for (const entry of this.document_store.content_states.values()) {
      if (entry.file_path === old_path && entry.buffer_id) {
        void this.document_port.close_buffer(entry.buffer_id).catch(() => {});
      }
    }
    const viewer = [...this.document_store.viewer_states.values()].find(
      (entry) => entry.file_path === old_path,
    );
    const content = viewer
      ? this.document_store.get_content_state(viewer.tab_id)
      : undefined;
    const file_type = detect_file_type(new_path) ?? viewer?.file_type ?? "text";
    this.document_store.rename_document(
      old_path,
      new_path,
      file_type,
      this.document_port.resolve_asset_url(vault_id, new_path),
    );
    if (
      viewer &&
      !content?.is_dirty &&
      (content?.status === "loading" || viewer.file_type !== file_type)
    ) {
      void this.ensure_content(new_path, true);
    }
  }

  close_document(tab_id: string): void {
    const existing = this.document_store.get_content_state(tab_id);
    if (existing?.buffer_id) {
      this.document_port.close_buffer(existing.buffer_id).catch(() => {});
    }
    this.document_store.clear_content_state(tab_id);
    this.document_store.remove_viewer_state(tab_id);
  }

  set_inactive_content_limit(limit: number): void {
    this.document_store.set_inactive_content_limit(limit);
  }

  sync_open_tabs(active_tab_id: string | null, open_tab_ids: string[]): void {
    const open_ids = new Set(open_tab_ids);

    for (const tab_id of [...this.document_store.content_states.keys()]) {
      if (!open_ids.has(tab_id)) {
        const existing = this.document_store.get_content_state(tab_id);
        if (existing?.buffer_id) {
          this.document_port.close_buffer(existing.buffer_id).catch(() => {});
        }
        this.document_store.clear_content_state(tab_id);
      }
    }

    for (const tab_id of [...this.document_store.viewer_states.keys()]) {
      if (!open_ids.has(tab_id)) {
        this.document_store.remove_viewer_state(tab_id);
      }
    }

    this.evict_inactive_content(active_tab_id);
  }

  private evict_inactive_content(active_tab_id: string | null): void {
    const ready_entries = [...this.document_store.content_states.values()]
      .filter(
        (entry) =>
          entry.status === "ready" &&
          entry.tab_id !== active_tab_id &&
          !entry.is_dirty,
      )
      .sort((a, b) => b.last_accessed_at - a.last_accessed_at);

    const entries_to_evict = ready_entries.slice(
      this.document_store.inactive_content_limit,
    );

    for (const entry of entries_to_evict) {
      if (entry.buffer_id) {
        this.document_port.close_buffer(entry.buffer_id).catch(() => {});
      }
      this.document_store.clear_content_state(entry.tab_id);
      this.document_store.set_load_status(entry.tab_id, "idle");
    }
  }
}
