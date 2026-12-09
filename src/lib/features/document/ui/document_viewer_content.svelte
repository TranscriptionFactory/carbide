<script lang="ts">
  import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import type {
    DocumentContentState,
    DocumentViewerState,
  } from "$lib/features/document/state/document_store.svelte";
  import PdfViewer from "$lib/features/document/ui/pdf_viewer.svelte";
  import EpubViewer from "$lib/features/document/ui/epub_viewer.svelte";
  import ImageViewer from "$lib/features/document/ui/image_viewer.svelte";
  import SheetHost from "$lib/features/document/ui/sheet_host.svelte";
  import CsvViewer from "$lib/features/document/ui/csv_viewer.svelte";
  import DocumentEditor from "$lib/features/document/ui/document_editor.svelte";
  import HtmlViewer from "$lib/features/document/ui/html_viewer.svelte";
  import HtmlLiveRenderer from "$lib/features/document/ui/html_live_renderer.svelte";
  import ViewModeToggle from "$lib/features/document/ui/view_mode_toggle.svelte";
  import SourceViewToggle from "$lib/features/document/ui/source_view_toggle.svelte";
  import { format_provenance_banner } from "$lib/features/document/domain/html_artifact_paste";
  import { CanvasViewer } from "$lib/features/canvas";
  import {
    supports_source_view,
    type HtmlViewMode,
    type PdfMetadata,
  } from "$lib/features/document/types/document";
  import { format_bytes } from "$lib/shared/utils/format_bytes";
  import { parent_folder_path } from "$lib/shared/utils/path";
  import { classify_html_link } from "$lib/features/document/domain/html_link";
  import { detect_file_type } from "$lib/features/document/domain/document_types";
  import { sheet_delimiter_for_path } from "$lib/features/document/domain/sheet_bridge";
  import type { HtmlFrameHeading } from "$lib/features/document/domain/html_frame_bridge";
  import { extract_html_headings } from "$lib/features/document/domain/html_outline";
  import CodeIcon from "@lucide/svelte/icons/code";
  import EyeIcon from "@lucide/svelte/icons/eye";
  import ZapIcon from "@lucide/svelte/icons/zap";
  import XIcon from "@lucide/svelte/icons/x";

  interface Props {
    viewer_state: DocumentViewerState;
    content_state: DocumentContentState | undefined;
  }

  let { viewer_state, content_state }: Props = $props();
  const { stores, services, action_registry } = use_app_context();
  const asset_url = $derived(content_state?.asset_url ?? null);
  const current_content = $derived(
    stores.document.get_current_content(viewer_state.tab_id),
  );
  const is_html = $derived(viewer_state.file_type === "html");
  const html_mode = $derived(viewer_state.html_view_mode);
  const has_source_view = $derived(
    supports_source_view(viewer_state.file_type) &&
      !stores.canvas.watches(
        stores.vault.vault?.id ?? "",
        viewer_state.file_path,
      ),
  );
  const is_drawing = $derived(
    viewer_state.file_type === "canvas" ||
      viewer_state.file_type === "excalidraw",
  );
  const filename = $derived(viewer_state.file_path.split("/").pop() ?? "");
  const source_filename = $derived(is_drawing ? `${filename}.json` : filename);
  const trust_level = $derived(
    is_html ? stores.document.get_trust_level(viewer_state.file_path) : "safe",
  );
  const live_allowed = $derived(
    trust_level === "live" || trust_level === "live+net",
  );
  const allow_network = $derived(trust_level === "live+net");
  const html_mode_options = $derived([
    { value: "source" as const, label: "Source", icon: CodeIcon },
    { value: "safe" as const, label: "Safe", icon: EyeIcon },
    {
      value: "live" as const,
      label: "Live",
      icon: ZapIcon,
      title: live_allowed
        ? "Run scripts (sandboxed)"
        : "Trust file to enable Live mode",
    },
  ]);
  const provenance = $derived(
    is_html ? stores.document.get_provenance(viewer_state.file_path) : null,
  );
  const provenance_banner = $derived(
    provenance ? format_provenance_banner(provenance) : null,
  );
  const html_asset_base = $derived.by(() => {
    const vault_id = stores.vault.vault?.id;
    if (!vault_id || !is_html) return undefined;
    const folder = parent_folder_path(viewer_state.file_path);
    return services.document.resolve_asset_url(
      vault_id,
      folder ? `${folder}/` : "",
    );
  });
  let html_renderer:
    | {
        scroll_to_heading(id: string): void;
        scroll_to_fragment?(fragment: string): void;
      }
    | undefined = $state();

  $effect(() => {
    if (is_html) {
      void services.document.refresh_trust_level(viewer_state.file_path);
      void services.document.refresh_provenance(viewer_state.file_path);
    }
  });

  function clear_provenance(): void {
    void action_registry.execute(ACTION_IDS.document_clear_provenance);
  }

  function handle_pdf_metadata(metadata: PdfMetadata): void {
    stores.document.set_pdf_metadata(viewer_state.tab_id, metadata);
  }

  function handle_editor_change(new_content: string): void {
    stores.document.set_edited_content(viewer_state.tab_id, new_content);
    stores.tab.set_dirty(viewer_state.tab_id, true);
  }

  function handle_scroll_change(scroll_top: number): void {
    stores.document.update_scroll(viewer_state.tab_id, scroll_top);
  }

  function handle_html_link(href: string): void {
    const target = classify_html_link(href, viewer_state.file_path);
    if (!target) return;
    if (target.kind === "external") {
      void action_registry.execute(ACTION_IDS.shell_open_url, target.url);
    } else if (target.kind === "fragment") {
      html_renderer?.scroll_to_fragment?.(target.fragment);
    } else {
      const filename = target.path.split("/").pop() ?? target.path;
      const document_type = detect_file_type(filename);
      if (document_type) {
        void action_registry.execute(ACTION_IDS.document_open, {
          file_path: target.path,
          initial_html_fragment: target.fragment,
        });
      } else {
        void action_registry.execute(ACTION_IDS.note_open, {
          note_path: target.path,
          initial_fragment: target.fragment,
        });
      }
    }
  }

  function handle_html_headings(headings: HtmlFrameHeading[]): void {
    stores.outline.set_headings(
      headings.map((heading, pos) => ({ ...heading, pos })),
      viewer_state.file_path,
    );
    if (viewer_state.html_fragment) {
      html_renderer?.scroll_to_fragment?.(viewer_state.html_fragment);
    }
  }

  $effect(() => {
    if (!is_html || html_mode !== "source" || current_content === null) return;
    stores.outline.set_headings(
      extract_html_headings(current_content),
      viewer_state.file_path,
    );
  });

  $effect(() => {
    const request = stores.document.html_outline_request;
    if (!request || request.tab_id !== viewer_state.tab_id) return;
    html_renderer?.scroll_to_heading(request.id);
  });

  function handle_epub_position_change(cfi: string): void {
    void action_registry.execute(ACTION_IDS.document_save_reading_position, {
      tab_id: viewer_state.tab_id,
      cfi,
    });
  }

  async function set_html_view_mode(mode: HtmlViewMode): Promise<void> {
    if (mode === "live" && !live_allowed) {
      const granted = await services.document.request_trust_grant(
        viewer_state.file_path,
      );
      if (!granted) return;
    }
    stores.document.set_html_view_mode(viewer_state.tab_id, mode);
  }
</script>

<div class="DocumentViewer">
  {#if is_html && current_content !== null}
    <ViewModeToggle
      aria_label="HTML view mode"
      options={html_mode_options}
      value={html_mode}
      on_select={(mode) => void set_html_view_mode(mode)}
    />
    {#if provenance_banner}
      <div class="DocumentViewer__provenance" role="status">
        <span class="DocumentViewer__provenance-text">{provenance_banner}</span>
        <button
          type="button"
          class="DocumentViewer__provenance-clear"
          aria-label="Clear provenance metadata"
          title="Clear provenance metadata"
          onclick={clear_provenance}
        >
          <XIcon />
        </button>
      </div>
    {/if}
  {:else if has_source_view}
    <SourceViewToggle
      file_type={viewer_state.file_type}
      source_view={viewer_state.source_view}
      sheet_edit={viewer_state.sheet_edit}
    />
  {/if}

  {#if (viewer_state.file_type === "canvas" || viewer_state.file_type === "excalidraw") && !viewer_state.source_view}
    <CanvasViewer
      tab_id={viewer_state.tab_id}
      file_path={viewer_state.file_path}
      file_type={viewer_state.file_type}
    />
  {:else if viewer_state.file_type === "pdf" && asset_url}
    {#key `${viewer_state.file_path}:${stores.ui.editor_settings.document_pdf_scroll_mode}`}
      <PdfViewer
        src={asset_url}
        initial_page={viewer_state.pdf_page}
        default_zoom={stores.ui.editor_settings.document_pdf_default_zoom}
        scroll_mode={stores.ui.editor_settings.document_pdf_scroll_mode}
        on_metadata={handle_pdf_metadata}
      />
    {/key}
  {:else if viewer_state.file_type === "epub" && asset_url}
    {#key `${viewer_state.tab_id}:${viewer_state.file_path}`}
      <EpubViewer
        src={asset_url}
        theme={stores.ui.active_theme}
        initial_cfi={viewer_state.cfi}
        on_position_change={handle_epub_position_change}
        flow={stores.ui.editor_settings.document_epub_flow}
        max_column_count={stores.ui.editor_settings
          .document_epub_max_column_count}
        max_inline_size={stores.ui.editor_settings
          .document_epub_max_inline_size}
        font_scale={stores.ui.editor_settings.document_epub_font_scale}
        line_height={stores.ui.editor_settings.document_epub_line_height}
      />
    {/key}
  {:else if viewer_state.file_type === "image" && asset_url}
    <ImageViewer
      src={asset_url}
      background_style={stores.ui.editor_settings.document_image_background}
    />
  {:else if is_html && current_content !== null}
    {#if html_mode === "source"}
      {#key `${viewer_state.tab_id}:${viewer_state.file_path}:${stores.ui.editor_settings.document_code_wrap ? "wrap" : "nowrap"}`}
        <DocumentEditor
          bind:this={html_renderer}
          content={current_content}
          filename={viewer_state.file_path.split("/").pop() ?? ""}
          on_change={handle_editor_change}
          wrap_lines={stores.ui.editor_settings.document_code_wrap}
          on_active_heading_change={(id) =>
            stores.outline.set_active_heading(id)}
          theme={stores.ui.active_theme.color_scheme}
          on_controller_change={(controller) =>
            services.document.register_editor_controller(controller)}
        />
      {/key}
    {:else if html_mode === "live" && live_allowed}
      <HtmlLiveRenderer
        bind:this={html_renderer}
        content={current_content}
        theme={stores.ui.active_theme}
        {allow_network}
        base_url={html_asset_base}
        initial_scroll_top={viewer_state.scroll_top}
        on_scroll_change={handle_scroll_change}
        on_link_click={handle_html_link}
        on_headings_change={handle_html_headings}
        on_active_heading_change={(id) => stores.outline.set_active_heading(id)}
      />
    {:else}
      <HtmlViewer
        bind:this={html_renderer}
        content={current_content}
        theme={stores.ui.active_theme.color_scheme}
        initial_scroll_top={viewer_state.scroll_top}
        on_scroll_change={handle_scroll_change}
        base_url={html_asset_base}
        on_link_click={handle_html_link}
        on_headings_change={handle_html_headings}
        on_active_heading_change={(id) => stores.outline.set_active_heading(id)}
      />
    {/if}
  {:else if has_source_view && viewer_state.source_view && current_content !== null}
    {#key `${viewer_state.tab_id}:${viewer_state.file_path}:${stores.ui.editor_settings.document_code_wrap ? "wrap" : "nowrap"}`}
      <DocumentEditor
        content={current_content}
        filename={source_filename}
        on_change={handle_editor_change}
        wrap_lines={stores.ui.editor_settings.document_code_wrap}
        theme={stores.ui.active_theme.color_scheme}
        on_controller_change={(controller) =>
          services.document.register_editor_controller(controller)}
      />
    {/key}
  {:else if viewer_state.file_type === "csv" && viewer_state.sheet_edit && current_content !== null}
    {#key `${viewer_state.tab_id}:${viewer_state.file_path}:${String(content_state?.revision ?? 0)}`}
      <SheetHost
        content={current_content}
        file_path={viewer_state.file_path}
        theme={stores.ui.active_theme.color_scheme}
        on_change={handle_editor_change}
        on_save_requested={() =>
          void action_registry.execute(ACTION_IDS.document_save)}
      />
    {/key}
  {:else if viewer_state.file_type === "csv" && current_content !== null}
    <CsvViewer
      content={current_content}
      delimiter={sheet_delimiter_for_path(viewer_state.file_path) ?? ""}
    />
  {:else if viewer_state.file_type === "text" && current_content !== null}
    {#key `${viewer_state.tab_id}:${viewer_state.file_path}:${stores.ui.editor_settings.document_code_wrap ? "wrap" : "nowrap"}`}
      <DocumentEditor
        content={current_content}
        filename={viewer_state.file_path.split("/").pop() ?? ""}
        on_change={handle_editor_change}
        wrap_lines={stores.ui.editor_settings.document_code_wrap}
        theme={stores.ui.active_theme.color_scheme}
        on_controller_change={(controller) =>
          services.document.register_editor_controller(controller)}
      />
    {/key}
  {:else if viewer_state.load_status === "error"}
    {@const error_msg = viewer_state.error_message ?? "Failed to load document"}
    {#if error_msg.startsWith("file_too_large:")}
      {@const size_bytes = Number(error_msg.split(":")[1])}
      <div class="DocumentViewer__state DocumentViewer__state--large-file">
        <span
          >This file is {format_bytes(size_bytes)} — exceeds the 5 MB display limit.</span
        >
        <button
          type="button"
          class="DocumentViewer__load-btn"
          onclick={() =>
            services.document.force_load_content(viewer_state.tab_id)}
        >
          Load anyway
        </button>
      </div>
    {:else}
      <div class="DocumentViewer__state DocumentViewer__state--error">
        <span>{error_msg}</span>
      </div>
    {/if}
  {:else}
    <div class="DocumentViewer__state">
      <span>Loading…</span>
    </div>
  {/if}
</div>

<style>
  .DocumentViewer {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
  }

  .DocumentViewer__provenance {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-3);
    background-color: var(--muted);
    border-bottom: 1px solid var(--border);
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    flex-shrink: 0;
  }

  .DocumentViewer__provenance-text {
    flex: 1;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .DocumentViewer__provenance-clear {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    padding: var(--space-0-5, 2px);
    border-radius: var(--radius-sm);
    color: var(--muted-foreground);
    background-color: transparent;
    transition: color var(--duration-fast) var(--ease-default);
  }

  .DocumentViewer__provenance-clear:hover {
    color: var(--foreground);
  }

  :global(.DocumentViewer__provenance-clear svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  .DocumentViewer__state {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 1;
    font-size: var(--text-sm);
    color: var(--muted-foreground);
  }

  .DocumentViewer__state--error {
    color: var(--destructive);
  }

  .DocumentViewer__state--large-file {
    flex-direction: column;
    gap: var(--space-3);
    color: var(--muted-foreground);
  }

  .DocumentViewer__load-btn {
    padding: var(--space-2) var(--space-4);
    font-size: var(--text-sm);
    font-weight: 500;
    border-radius: var(--radius-md);
    background-color: var(--secondary);
    color: var(--secondary-foreground);
    transition: background-color var(--duration-fast) var(--ease-default);
  }

  .DocumentViewer__load-btn:hover {
    background-color: var(--secondary-hover, var(--muted));
  }
</style>
