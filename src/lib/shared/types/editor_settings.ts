import {
  BUILTIN_PROVIDER_PRESETS,
  type AiProviderConfig,
} from "$lib/shared/types/ai_provider_config";
import type {
  AiInlineCommand,
  AiQuestionRecipe,
} from "$lib/shared/types/prompt_recipe";
import {
  DEFAULT_PDF_EXPORT_OPTIONS,
  coerce_pdf_export_options,
  type PdfExportOptions,
} from "$lib/shared/types/pdf_export";

// STT removed — archived on archive/stt-main
// export type SttInsertMode = "cursor" | "new_line" | "new_block";

export type SettingsCategory =
  | "general"
  | "appearance"
  | "editor"
  | "files"
  | "links"
  | "ai"
  | "keyboard"
  | "git"
  | "terminal"
  | "tools";

export type GitAutocommitMode = "off" | "on_save" | "interval";
export type GitPullStrategy = "merge" | "rebase" | "ff_only";
export type DocumentPdfZoomMode = "actual_size" | "fit_width";
export type DocumentPdfScrollMode = "continuous" | "paginated";
export type DocumentImageBackground = "checkerboard" | "light" | "dark";
export type DocumentEpubFlow = "paginated" | "scrolled";
export type EditorSpacingDensity =
  | "extra_compact"
  | "compact"
  | "normal"
  | "relaxed"
  | "spacious";
export type EditorLinkUnderlineStyle = "solid" | "dotted" | "wavy";
export type EditorWidthMode = "normal" | "wide";
export type EditorDividerStyle = "gradient" | "solid" | "dashed" | "dotted";
export type EditorCodeBlockPadding = EditorSpacingDensity;
export type EditorCodeBlockRadius = "tight" | "normal" | "soft";
export type EditorBlockquotePadding = EditorSpacingDensity;
export type EditorTableSpacingDensity = EditorSpacingDensity;
export type TerminalFontWeight =
  | "normal"
  | "bold"
  | "100"
  | "200"
  | "300"
  | "400"
  | "500"
  | "600"
  | "700"
  | "800"
  | "900";
export type TerminalCursorStyle = "block" | "underline" | "bar";
export type DailyNoteSubfolderFormat = "none" | "year" | "year_month";
export type PanelSide = "left" | "right";
export type WorkbenchLocation = "primary" | "secondary" | "panel";
export type ViewLocations = Record<string, WorkbenchLocation>;
export type PanelStyle = "floating" | "flush";
export type TabStyle = "connected" | "pill";
export type ToolbarVisibility = "always_show" | "always_hide";
export type BlockDragHandleMode = "off" | "on_hover" | "always";
export type FileTreeStyle =
  | "default"
  | "airy_minimal"
  | "compact"
  | "macos_finder"
  | "refined";
export type FileTreeBlurbPosition = "caption" | "heading";

export type FileTreeMode = "tree" | "drilldown" | "recents" | "bases";
export type RecentsSort = "modified" | "created" | "title";
export type SortDirection = "asc" | "desc";
export const RECENTS_CUSTOM_PREFIX = "custom:";
export type RecentsPeriod =
  | "all"
  | "today"
  | "week"
  | "month"
  | `custom:${string}`;

export const WORKBENCH_LOCATIONS: readonly WorkbenchLocation[] = [
  "primary",
  "secondary",
  "panel",
];

export function is_workbench_location(
  value: unknown,
): value is WorkbenchLocation {
  return (WORKBENCH_LOCATIONS as readonly unknown[]).includes(value);
}

export function coerce_status_bar_hidden_items(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((id): id is string => typeof id === "string");
}

export function coerce_view_locations(value: unknown): ViewLocations {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    return {};
  const result: ViewLocations = {};
  for (const [id, location] of Object.entries(value)) {
    if (is_workbench_location(location)) result[id] = location;
  }
  return result;
}

/* A stored period can name a preset an older build had and this one does not
   ("quarter"): the `typeof` check in apply_global_only_overrides cannot see
   that, and the unknown member used to reach the query builder as a NaN cutoff
   — an empty Recents with no error. */
const RECENTS_CUSTOM_RANGE = /^\d{4}-\d{2}-\d{2}\.\.\d{4}-\d{2}-\d{2}$/;

export function coerce_recents_period(value: unknown): RecentsPeriod {
  if (
    value === "all" ||
    value === "today" ||
    value === "week" ||
    value === "month"
  ) {
    return value;
  }
  if (
    typeof value === "string" &&
    value.startsWith(RECENTS_CUSTOM_PREFIX) &&
    RECENTS_CUSTOM_RANGE.test(value.slice(RECENTS_CUSTOM_PREFIX.length))
  ) {
    return value as RecentsPeriod;
  }
  return "all";
}

export type GraphGroupMode = "folder" | "cluster" | "tag" | "degree" | "none";
export type GraphOrderMode = "name" | "date_created" | "date_modified";
export type LintFormatter = "prettier" | "rumdl";
export type MarkdownLspProvider = "iwes" | "markdown_oxide" | "marksman";
export type EmbeddingModelId =
  | "snowflake-arctic-embed-xs"
  | "snowflake-arctic-embed-s"
  | "snowflake-arctic-embed-m"
  | "bge-small-en-v1.5"
  | "all-MiniLM-L6-v2";

export const EMBEDDING_MODEL_OPTIONS: {
  value: EmbeddingModelId;
  label: string;
  description: string;
}[] = [
  {
    value: "snowflake-arctic-embed-xs",
    label: "Arctic Embed XS",
    description: "384 dims, ~30 MB",
  },
  {
    value: "snowflake-arctic-embed-s",
    label: "Arctic Embed S",
    description: "384 dims, ~130 MB",
  },
  {
    value: "snowflake-arctic-embed-m",
    label: "Arctic Embed M",
    description: "768 dims, ~440 MB",
  },
  {
    value: "bge-small-en-v1.5",
    label: "BGE Small EN v1.5",
    description: "384 dims, ~130 MB",
  },
  {
    value: "all-MiniLM-L6-v2",
    label: "MiniLM L6 v2",
    description: "384 dims, ~90 MB",
  },
];

export type EmbeddingScope = "markdown" | "documents" | "all";

export const EMBEDDING_SCOPE_OPTIONS: {
  value: EmbeddingScope;
  label: string;
  description: string;
}[] = [
  {
    value: "markdown",
    label: "Markdown only",
    description: "notes and canvases",
  },
  {
    value: "documents",
    label: "Markdown + documents",
    description: "adds PDF, HTML, EPUB, text, linked sources",
  },
  {
    value: "all",
    label: "Everything",
    description: "adds code files",
  },
];

export type EditorSettings = {
  attachment_folder: string;
  ignored_folders: string[];
  show_hidden_files: boolean;
  autosave_enabled: boolean;
  autosave_delay_ms: number;
  git_autocommit_mode: GitAutocommitMode;
  git_autocommit_interval_minutes: number;
  git_pull_strategy: GitPullStrategy;
  git_auto_fetch_interval_minutes: number;
  show_vault_dashboard_on_open: boolean;
  max_open_tabs: number;
  editor_readable_line_length: boolean;
  editor_width_mode: EditorWidthMode;
  editor_selection_color: string;
  editor_heading_spacing_density: EditorSpacingDensity;
  editor_paragraph_spacing_density: EditorSpacingDensity;
  editor_list_spacing_density: EditorSpacingDensity;
  editor_code_block_padding: EditorCodeBlockPadding;
  editor_code_block_radius: EditorCodeBlockRadius;
  editor_code_block_wrap: boolean;
  editor_table_spacing_density: EditorTableSpacingDensity;
  editor_blockquote_padding: EditorBlockquotePadding;
  editor_blockquote_border_width: 2 | 3 | 4;
  editor_link_underline_style: EditorLinkUnderlineStyle;
  editor_divider_style: EditorDividerStyle;
  editor_divider_thickness_px: number;
  editor_divider_color: string;
  editor_divider_spacing: EditorSpacingDensity;
  source_editor_line_numbers: boolean;
  editor_spellcheck: boolean;
  editor_heading_markers: boolean;
  sticky_headings: boolean;
  editor_syntax_reveal: boolean;
  terminal_shell_path: string;
  terminal_font_size_px: number;
  terminal_cursor_blink: boolean;
  terminal_follow_active_vault: boolean;
  terminal_background_color: string;
  terminal_foreground_color: string;
  terminal_font_family: string;
  terminal_font_weight: TerminalFontWeight;
  terminal_font_weight_bold: TerminalFontWeight;
  terminal_line_height: number;
  terminal_cursor_style: TerminalCursorStyle;
  terminal_scrollback: number;
  ai_enabled: boolean;
  ai_providers: AiProviderConfig[];
  ai_inline_commands: AiInlineCommand[];
  ai_question_recipes: AiQuestionRecipe[];
  ai_default_provider_id: string;
  ai_execution_timeout_seconds: number;
  ai_vault_context_enabled: boolean;
  ai_inline_vault_context: boolean;
  ai_vault_context_similar_limit: number;
  ai_vault_context_include_links: boolean;
  ai_vault_context_similarity_threshold: number;
  ai_rag_retrieve_limit: number;
  ai_rag_context_token_budget?: number;
  ai_rag_history_token_budget: number;
  // 0 keeps every session forever.
  assistant_session_retention_days: number;
  // I6: ambient notices are opt-in. Deliberately NOT listed in
  // GLOBAL_ONLY_SETTING_KEYS — ambient scans a *vault's* links, so the opt-in
  // is per-vault, unlike every other ai_*/assistant_* key. Consequence, named
  // rather than discovered: vault-scoped writes are skipped in browse mode
  // (settings_service.ts:162, and again in Rust at vault_settings/service.rs:160),
  // so this toggle does not persist there. Acceptable — ambient needs a vault
  // to have anything to scan.
  ambient_notices_enabled: boolean;
  // Vault-scoped like the toggle above. Cosine similarity, 0–1, higher is
  // stricter — NOT a distance like ai_vault_context_similarity_threshold.
  ambient_missing_link_min_score: number;
  // 0 disables the missing-link producer without a Rust call.
  ambient_missing_link_max_notices: number;
  // Vault-scoped for the same reason as ambient's opt-in: a trigger folder is a
  // property of a vault, not of the app. Off by default — an unattended run
  // starts an agent with no one watching, so it is opt-in per vault.
  unattended_runs_enabled: boolean;
  // Vault-relative folder whose new notes start an unattended run. Empty means
  // no folder trigger; the manual run-now action still works.
  unattended_trigger_folder: string;
  document_pdf_default_zoom: DocumentPdfZoomMode;
  document_pdf_scroll_mode: DocumentPdfScrollMode;
  document_code_wrap: boolean;
  document_image_background: DocumentImageBackground;
  document_epub_flow: DocumentEpubFlow;
  document_epub_max_column_count: number;
  document_epub_max_inline_size: number;
  document_epub_font_scale: number;
  document_epub_line_height: number;
  document_inactive_cache_limit: number;
  pdf_export: PdfExportOptions;
  semantic_similarity_threshold: number;
  semantic_suggested_links_limit: number;
  semantic_graph_edges_per_note: number;
  semantic_omnibar_enabled: boolean;
  graph_force_link_distance: number;
  graph_force_charge_strength: number;
  graph_force_collision_radius: number;
  graph_force_charge_max_distance: number;
  graph_group_mode: GraphGroupMode;
  graph_group_order: GraphOrderMode;
  panel_style: PanelStyle;
  tab_style: TabStyle;
  editor_toolbar_visibility: ToolbarVisibility;
  show_inline_frontmatter: boolean;
  file_tree_style: FileTreeStyle;
  file_tree_show_blurb: boolean;
  file_tree_blurb_position: FileTreeBlurbPosition;
  file_tree_show_linked_sources: boolean;
  file_tree_mode: FileTreeMode;
  recents_sort: { option: RecentsSort; direction: SortDirection };
  recents_period: RecentsPeriod;
  recents_show_non_markdown: boolean;
  default_note_name_template: string;
  lint_enabled: boolean;
  lint_format_on_save: boolean;
  lint_formatter: LintFormatter;
  lint_rules_toml: string;
  rumdl_binary_path: string;
  markdown_lsp_enabled: boolean;
  markdown_lsp_provider: MarkdownLspProvider;
  markdown_lsp_binary_path: string;
  iwe_ai_provider_id: string;
  reference_enabled: boolean;
  reference_citation_style: string;
  reference_include_sources_in_search: boolean;
  editor_block_drag_handle: BlockDragHandleMode;
  vim_nav_enabled: boolean;
  mcp_enabled: boolean;
  close_to_tray: boolean;
  // STT removed — archived on archive/stt-main
  // stt_enabled: boolean;
  // stt_model_id: string;
  // stt_language: string;
  // stt_vad_threshold: number;
  // stt_filter_filler_words: boolean;
  // stt_custom_words: string[];
  // stt_idle_unload_minutes: number;
  // stt_insert_mode: SttInsertMode;
  // stt_streaming_enabled: boolean;
  // stt_ai_cleanup_enabled: boolean;
  // stt_ai_cleanup_prompt: string;
  embedding_model_id: EmbeddingModelId;
  embedding_scope: EmbeddingScope;
  embedding_note_enabled: boolean;
  embedding_block_enabled: boolean;
  search_rerank_enabled: boolean;
  native_link_hover_enabled: boolean;
  native_wiki_suggest_enabled: boolean;
  native_link_click_enabled: boolean;
  diagnostics_display_enabled: boolean;
  daily_notes_folder: string;
  daily_note_name_format: string;
  daily_note_subfolder_format: DailyNoteSubfolderFormat;
  memory_folder: string;
  sidebar_views_config: { id: string; visible: boolean }[];
  view_locations: ViewLocations;
  status_bar_hidden_items: string[];
};

export const DEFAULT_EDITOR_SETTINGS: EditorSettings = {
  attachment_folder: ".assets",
  ignored_folders: [],
  show_hidden_files: false,
  autosave_enabled: true,
  autosave_delay_ms: 2000,
  git_autocommit_mode: "off",
  git_autocommit_interval_minutes: 5,
  git_pull_strategy: "merge",
  git_auto_fetch_interval_minutes: 0,
  show_vault_dashboard_on_open: false,
  max_open_tabs: 5,
  editor_readable_line_length: true,
  editor_width_mode: "normal",
  editor_selection_color: "",
  editor_heading_spacing_density: "normal",
  editor_paragraph_spacing_density: "normal",
  editor_list_spacing_density: "normal",
  editor_code_block_padding: "normal",
  editor_code_block_radius: "normal",
  editor_code_block_wrap: false,
  editor_table_spacing_density: "normal",
  editor_blockquote_padding: "normal",
  editor_blockquote_border_width: 2,
  editor_link_underline_style: "solid",
  editor_divider_style: "solid",
  editor_divider_thickness_px: 1,
  editor_divider_color: "",
  editor_divider_spacing: "normal",
  source_editor_line_numbers: false,
  editor_spellcheck: true,
  editor_heading_markers: false,
  sticky_headings: true,
  editor_syntax_reveal: true,
  terminal_shell_path: "/bin/zsh",
  terminal_font_size_px: 13,
  terminal_cursor_blink: true,
  terminal_follow_active_vault: false,
  terminal_background_color: "",
  terminal_foreground_color: "",
  terminal_font_family: "",
  terminal_font_weight: "normal",
  terminal_font_weight_bold: "bold",
  terminal_line_height: 1.3,
  terminal_cursor_style: "block",
  terminal_scrollback: 1000,
  ai_enabled: true,
  ai_providers: BUILTIN_PROVIDER_PRESETS,
  ai_inline_commands: [],
  ai_question_recipes: [],
  ai_default_provider_id: "auto",
  ai_execution_timeout_seconds: 300,
  ai_vault_context_enabled: true,
  ai_inline_vault_context: false,
  ai_vault_context_similar_limit: 5,
  ai_vault_context_include_links: true,
  ai_vault_context_similarity_threshold: 0.5,
  ai_rag_retrieve_limit: 15,
  ai_rag_history_token_budget: 1500,
  assistant_session_retention_days: 30,
  ambient_notices_enabled: false,
  ambient_missing_link_min_score: 0.6,
  ambient_missing_link_max_notices: 3,
  unattended_runs_enabled: false,
  unattended_trigger_folder: "Inbox",
  document_pdf_default_zoom: "fit_width",
  document_pdf_scroll_mode: "continuous",
  document_code_wrap: true,
  document_image_background: "checkerboard",
  document_epub_flow: "scrolled",
  document_epub_max_column_count: 2,
  document_epub_max_inline_size: 720,
  document_epub_font_scale: 100,
  document_epub_line_height: 1.6,
  document_inactive_cache_limit: 3,
  pdf_export: { ...DEFAULT_PDF_EXPORT_OPTIONS },
  semantic_similarity_threshold: 0.5,
  semantic_suggested_links_limit: 5,
  semantic_graph_edges_per_note: 3,
  semantic_omnibar_enabled: true,
  graph_force_link_distance: 80,
  graph_force_charge_strength: -200,
  graph_force_collision_radius: 20,
  graph_force_charge_max_distance: 500,
  graph_group_mode: "folder",
  graph_group_order: "name",
  panel_style: "floating",
  tab_style: "connected",
  editor_toolbar_visibility: "always_show",
  show_inline_frontmatter: true,
  file_tree_style: "airy_minimal",
  file_tree_show_blurb: false,
  file_tree_blurb_position: "caption",
  file_tree_show_linked_sources: true,
  file_tree_mode: "tree",
  recents_sort: { option: "modified", direction: "desc" },
  recents_period: "all",
  recents_show_non_markdown: true,
  default_note_name_template: "",
  lint_enabled: true,
  lint_format_on_save: false,
  lint_formatter: "prettier",
  lint_rules_toml: "",
  rumdl_binary_path: "",
  markdown_lsp_enabled: true,
  markdown_lsp_provider: "iwes",
  markdown_lsp_binary_path: "",
  iwe_ai_provider_id: "auto",
  reference_enabled: false,
  reference_citation_style: "apa",
  reference_include_sources_in_search: true,
  editor_block_drag_handle: "on_hover",
  vim_nav_enabled: false,
  mcp_enabled: true,
  close_to_tray: false,
  // STT removed — archived on archive/stt-main
  // stt_enabled: false,
  // stt_model_id: "moonshine-base",
  // stt_language: "auto",
  // stt_vad_threshold: 0.3,
  // stt_filter_filler_words: true,
  // stt_custom_words: [],
  // stt_idle_unload_minutes: 5,
  // stt_insert_mode: "cursor",
  // stt_streaming_enabled: true,
  // stt_ai_cleanup_enabled: false,
  // stt_ai_cleanup_prompt:
  //   "Clean up this dictated text. Fix grammar, remove filler words, maintain the speaker's intent and tone.",
  embedding_model_id: "snowflake-arctic-embed-xs",
  embedding_scope: "documents",
  embedding_note_enabled: true,
  embedding_block_enabled: true,
  search_rerank_enabled: false,
  native_link_hover_enabled: true,
  native_wiki_suggest_enabled: true,
  native_link_click_enabled: true,
  diagnostics_display_enabled: true,
  daily_notes_folder: "Journal",
  daily_note_name_format: "%Y-%m-%d",
  daily_note_subfolder_format: "none",
  memory_folder: "Memory",
  sidebar_views_config: [
    { id: "explorer", visible: true },
    { id: "starred", visible: true },
    { id: "dashboard", visible: false },
    { id: "tasks", visible: true },
    { id: "daily_notes", visible: true },
    { id: "tags", visible: true },
    { id: "graph", visible: true },
    { id: "source_control", visible: true },
  ],
  view_locations: {},
  status_bar_hidden_items: ["theme_mode"],
};

export const SETTINGS_KEY = "editor" as const;

export const EDITOR_SPACING_DENSITY_OPTIONS: {
  value: EditorSpacingDensity;
  label: string;
}[] = [
  { value: "extra_compact", label: "Extra Compact" },
  { value: "compact", label: "Compact" },
  { value: "normal", label: "Normal" },
  { value: "relaxed", label: "Relaxed" },
  { value: "spacious", label: "Spacious" },
];

export const EDITOR_CODE_BLOCK_RADIUS_OPTIONS: {
  value: EditorCodeBlockRadius;
  label: string;
}[] = [
  { value: "tight", label: "Tight" },
  { value: "normal", label: "Normal" },
  { value: "soft", label: "Soft" },
];

export const EDITOR_LINK_UNDERLINE_STYLE_OPTIONS: {
  value: EditorLinkUnderlineStyle;
  label: string;
}[] = [
  { value: "solid", label: "Solid" },
  { value: "dotted", label: "Dotted" },
  { value: "wavy", label: "Wavy" },
];

export const EDITOR_DIVIDER_STYLE_OPTIONS: {
  value: EditorDividerStyle;
  label: string;
}[] = [
  { value: "gradient", label: "Gradient" },
  { value: "solid", label: "Solid" },
  { value: "dashed", label: "Dashed" },
  { value: "dotted", label: "Dotted" },
];

export const EDITOR_TOOLBAR_VISIBILITY_OPTIONS: {
  value: ToolbarVisibility;
  label: string;
}[] = [
  { value: "always_show", label: "Always Show" },
  { value: "always_hide", label: "Always Hide" },
];

export const EDITOR_WIDTH_MODE_OPTIONS: {
  value: EditorWidthMode;
  label: string;
}[] = [
  { value: "normal", label: "Normal" },
  { value: "wide", label: "Wide" },
];

export const EDITOR_BLOCK_DRAG_HANDLE_OPTIONS: {
  value: BlockDragHandleMode;
  label: string;
}[] = [
  { value: "off", label: "Off" },
  { value: "on_hover", label: "On Hover" },
  { value: "always", label: "Always" },
];

export const GRAPH_GROUP_MODE_OPTIONS: {
  value: GraphGroupMode;
  label: string;
}[] = [
  { value: "folder", label: "Folder" },
  { value: "cluster", label: "Cluster" },
  { value: "tag", label: "Tag" },
  { value: "degree", label: "Connections" },
  { value: "none", label: "No grouping" },
];

export const GRAPH_ORDER_MODE_OPTIONS: {
  value: GraphOrderMode;
  label: string;
}[] = [
  { value: "name", label: "Order by name" },
  { value: "date_created", label: "Order by created" },
  { value: "date_modified", label: "Order by modified" },
];

export const GLOBAL_ONLY_SETTING_KEYS: readonly (keyof EditorSettings)[] = [
  "show_vault_dashboard_on_open",
  "git_autocommit_mode",
  "git_autocommit_interval_minutes",
  "git_pull_strategy",
  "git_auto_fetch_interval_minutes",
  "autosave_enabled",
  "autosave_delay_ms",
  "editor_readable_line_length",
  "editor_width_mode",
  "editor_selection_color",
  "editor_heading_spacing_density",
  "editor_paragraph_spacing_density",
  "editor_list_spacing_density",
  "editor_code_block_padding",
  "editor_code_block_radius",
  "editor_code_block_wrap",
  "editor_table_spacing_density",
  "editor_blockquote_padding",
  "editor_blockquote_border_width",
  "editor_link_underline_style",
  "editor_divider_style",
  "editor_divider_thickness_px",
  "editor_divider_color",
  "editor_divider_spacing",
  "source_editor_line_numbers",
  "editor_spellcheck",
  "editor_heading_markers",
  "sticky_headings",
  "editor_syntax_reveal",
  "terminal_shell_path",
  "terminal_font_size_px",
  "terminal_cursor_blink",
  "terminal_follow_active_vault",
  "terminal_background_color",
  "terminal_foreground_color",
  "terminal_font_family",
  "terminal_font_weight",
  "terminal_font_weight_bold",
  "terminal_line_height",
  "terminal_cursor_style",
  "terminal_scrollback",
  "ai_enabled",
  "ai_providers",
  "ai_inline_commands",
  "ai_question_recipes",
  "ai_default_provider_id",
  "ai_execution_timeout_seconds",
  "ai_vault_context_enabled",
  "ai_inline_vault_context",
  "ai_vault_context_similar_limit",
  "ai_vault_context_include_links",
  "ai_vault_context_similarity_threshold",
  "ai_rag_retrieve_limit",
  "ai_rag_context_token_budget",
  "ai_rag_history_token_budget",
  "assistant_session_retention_days",
  "iwe_ai_provider_id",
  "document_pdf_default_zoom",
  "document_pdf_scroll_mode",
  "document_code_wrap",
  "document_image_background",
  "document_epub_flow",
  "document_epub_max_column_count",
  "document_epub_max_inline_size",
  "document_epub_font_scale",
  "document_epub_line_height",
  "document_inactive_cache_limit",
  "pdf_export",
  "graph_force_link_distance",
  "graph_force_charge_strength",
  "graph_force_collision_radius",
  "graph_force_charge_max_distance",
  "graph_group_mode",
  "graph_group_order",
  "panel_style",
  "view_locations",
  "status_bar_hidden_items",
  "tab_style",
  "editor_toolbar_visibility",
  "show_inline_frontmatter",
  "file_tree_style",
  "file_tree_show_blurb",
  "file_tree_blurb_position",
  "file_tree_mode",
  "recents_sort",
  "recents_period",
  "recents_show_non_markdown",
  "editor_block_drag_handle",
  "vim_nav_enabled",
  "mcp_enabled",
  "close_to_tray",
  // STT removed — archived on archive/stt-main
  // "stt_enabled",
  // "stt_model_id",
  // "stt_language",
  // "stt_vad_threshold",
  // "stt_filter_filler_words",
  // "stt_custom_words",
  // "stt_idle_unload_minutes",
  // "stt_insert_mode",
  // "stt_streaming_enabled",
  // "stt_ai_cleanup_enabled",
  // "stt_ai_cleanup_prompt",
  "embedding_model_id",
  "embedding_note_enabled",
  "embedding_block_enabled",
  "search_rerank_enabled",
] as const;

const GLOBAL_ONLY_SET = new Set<string>(GLOBAL_ONLY_SETTING_KEYS);

// Global-only keys declared optional on EditorSettings have no
// DEFAULT_EDITOR_SETTINGS entry, so a load's base value is always undefined and
// `typeof` cannot recover the type a stored value must match. Declare it here.
export const OPTIONAL_GLOBAL_ONLY_TYPES: Partial<
  Record<keyof EditorSettings, string>
> = {
  ai_rag_context_token_budget: "number",
};

// A `typeof` match is the whole check apply_global_only_overrides applies, so
// a stored value that keeps the type but left the union (a preset dropped in a
// later build) still loads. These sanitize such a value down to one the current
// build accepts.
const GLOBAL_ONLY_VALUE_SANITIZERS: Partial<
  Record<keyof EditorSettings, (value: unknown) => unknown>
> = {
  recents_period: coerce_recents_period,
  pdf_export: coerce_pdf_export_options,
  view_locations: coerce_view_locations,
  status_bar_hidden_items: coerce_status_bar_hidden_items,
};

export function omit_global_only_keys(
  record: Record<string, unknown>,
): Record<string, unknown> {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (!GLOBAL_ONLY_SET.has(key)) {
      result[key] = value;
    }
  }
  return result;
}

export async function apply_global_only_overrides(
  base: EditorSettings,
  get_setting: (key: string) => Promise<unknown>,
): Promise<EditorSettings> {
  const result = { ...base };
  const entries = await Promise.all(
    GLOBAL_ONLY_SETTING_KEYS.map(async (key) => ({
      key,
      value: await get_setting(key),
    })),
  );
  for (const { key, value } of entries) {
    const expected_type =
      base[key] === undefined
        ? OPTIONAL_GLOBAL_ONLY_TYPES[key]
        : typeof base[key];
    if (
      value !== null &&
      typeof value === expected_type &&
      Array.isArray(value) === Array.isArray(base[key])
    ) {
      const sanitize = GLOBAL_ONLY_VALUE_SANITIZERS[key];
      (result as Record<string, unknown>)[key] = sanitize
        ? sanitize(value)
        : value;
    }
  }
  return result;
}
