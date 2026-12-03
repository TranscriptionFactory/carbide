import { describe, expect, it } from "vitest";
import type { EditorSettings } from "$lib/shared/types/editor_settings";
import {
  SETTINGS_CATALOG,
  SETTINGS_GROUPS,
  group_sections,
} from "$lib/features/settings/domain/settings_catalog";
import { SETTINGS_SLOT_IDS } from "$lib/features/settings/domain/settings_schema";

// A new EditorSettings key fails type checking here until it is listed, and
// then fails the placement test below until it has a home.
const EVERY_SETTING_KEY: Record<keyof EditorSettings, true> = {
  attachment_folder: true,
  ignored_folders: true,
  show_hidden_files: true,
  autosave_enabled: true,
  autosave_delay_ms: true,
  git_autocommit_mode: true,
  git_autocommit_interval_minutes: true,
  git_pull_strategy: true,
  git_auto_fetch_interval_minutes: true,
  show_vault_dashboard_on_open: true,
  max_open_tabs: true,
  editor_readable_line_length: true,
  editor_width_mode: true,
  editor_selection_color: true,
  editor_heading_spacing_density: true,
  editor_paragraph_spacing_density: true,
  editor_list_spacing_density: true,
  editor_code_block_padding: true,
  editor_code_block_radius: true,
  editor_code_block_wrap: true,
  editor_table_spacing_density: true,
  editor_blockquote_padding: true,
  editor_blockquote_border_width: true,
  editor_link_underline_style: true,
  editor_divider_style: true,
  editor_divider_thickness_px: true,
  editor_divider_color: true,
  editor_divider_spacing: true,
  source_editor_line_numbers: true,
  editor_spellcheck: true,
  editor_heading_markers: true,
  sticky_headings: true,
  editor_syntax_reveal: true,
  terminal_shell_path: true,
  terminal_font_size_px: true,
  terminal_cursor_blink: true,
  terminal_follow_active_vault: true,
  terminal_background_color: true,
  terminal_foreground_color: true,
  terminal_font_family: true,
  terminal_font_weight: true,
  terminal_font_weight_bold: true,
  terminal_line_height: true,
  terminal_cursor_style: true,
  terminal_scrollback: true,
  ai_enabled: true,
  ai_providers: true,
  ai_inline_commands: true,
  ai_question_recipes: true,
  ai_default_provider_id: true,
  ai_execution_timeout_seconds: true,
  ai_vault_context_enabled: true,
  ai_inline_vault_context: true,
  ai_vault_context_similar_limit: true,
  ai_vault_context_include_links: true,
  ai_vault_context_similarity_threshold: true,
  ai_rag_retrieve_limit: true,
  ai_rag_context_token_budget: true,
  ai_rag_history_token_budget: true,
  assistant_session_retention_days: true,
  ambient_notices_enabled: true,
  ambient_missing_link_min_score: true,
  ambient_missing_link_max_notices: true,
  unattended_runs_enabled: true,
  unattended_trigger_folder: true,
  document_pdf_default_zoom: true,
  document_pdf_scroll_mode: true,
  document_code_wrap: true,
  document_image_background: true,
  document_epub_flow: true,
  document_epub_max_column_count: true,
  document_epub_max_inline_size: true,
  document_epub_font_scale: true,
  document_epub_line_height: true,
  document_inactive_cache_limit: true,
  pdf_export: true,
  semantic_similarity_threshold: true,
  semantic_suggested_links_limit: true,
  semantic_graph_edges_per_note: true,
  semantic_omnibar_enabled: true,
  graph_force_link_distance: true,
  graph_force_charge_strength: true,
  graph_force_collision_radius: true,
  graph_force_charge_max_distance: true,
  graph_group_mode: true,
  graph_group_order: true,
  panel_style: true,
  tab_style: true,
  editor_toolbar_visibility: true,
  show_inline_frontmatter: true,
  file_tree_style: true,
  file_tree_show_blurb: true,
  file_tree_blurb_position: true,
  file_tree_show_linked_sources: true,
  file_tree_mode: true,
  recents_sort: true,
  recents_period: true,
  recents_show_non_markdown: true,
  default_note_name_template: true,
  lint_enabled: true,
  lint_format_on_save: true,
  lint_formatter: true,
  lint_rules_toml: true,
  rumdl_binary_path: true,
  markdown_lsp_enabled: true,
  markdown_lsp_provider: true,
  markdown_lsp_binary_path: true,
  iwe_ai_provider_id: true,
  reference_enabled: true,
  reference_citation_style: true,
  reference_include_sources_in_search: true,
  editor_block_drag_handle: true,
  vim_nav_enabled: true,
  mcp_enabled: true,
  close_to_tray: true,
  embedding_model_id: true,
  embedding_scope: true,
  embedding_note_enabled: true,
  embedding_block_enabled: true,
  search_rerank_enabled: true,
  native_link_hover_enabled: true,
  native_wiki_suggest_enabled: true,
  native_link_click_enabled: true,
  diagnostics_display_enabled: true,
  daily_notes_folder: true,
  daily_note_name_format: true,
  daily_note_subfolder_format: true,
  memory_folder: true,
  sidebar_views_config: true,
  view_locations: true,
  status_bar_hidden_items: true,
};

const EXTERNALLY_EDITED_SETTING_KEYS: readonly (keyof EditorSettings)[] = [
  "file_tree_mode",
  "graph_group_mode",
  "graph_group_order",
  "pdf_export",
  "recents_period",
  "recents_show_non_markdown",
  "recents_sort",
  "view_locations",
  "status_bar_hidden_items",
];

const ALL_KEYS = Object.keys(EVERY_SETTING_KEY) as (keyof EditorSettings)[];

function catalog_entries_for(key: keyof EditorSettings) {
  return SETTINGS_CATALOG.filter((setting) => setting.key === key);
}

describe("settings catalog covers every setting exactly once", () => {
  it.each(ALL_KEYS)("%s has exactly one home", (key) => {
    const in_catalog = catalog_entries_for(key).length;
    const edited_elsewhere = EXTERNALLY_EDITED_SETTING_KEYS.includes(key)
      ? 1
      : 0;

    expect(in_catalog + edited_elsewhere).toBe(1);
  });

  it("lists only real keys as edited outside the dialog", () => {
    expect(ALL_KEYS).toEqual(
      expect.arrayContaining([...EXTERNALLY_EDITED_SETTING_KEYS]),
    );
  });

  it("gives every entry a unique id", () => {
    const ids = SETTINGS_CATALOG.map((setting) => setting.id);

    expect(new Set(ids).size).toBe(ids.length);
  });

  it("mounts every bespoke slot exactly once", () => {
    const used = SETTINGS_CATALOG.flatMap((setting) =>
      setting.control.kind === "slot" ? [setting.control.slot] : [],
    );

    expect([...used].sort()).toEqual([...SETTINGS_SLOT_IDS].sort());
  });
});

describe("settings catalog entries are complete", () => {
  it.each(SETTINGS_CATALOG.map((setting) => [setting.id, setting] as const))(
    "%s has a label, description and search keywords",
    (_id, setting) => {
      expect(setting.label.trim()).not.toBe("");
      expect(setting.description.trim().length).toBeGreaterThan(10);
      expect(setting.keywords.length).toBeGreaterThan(0);
    },
  );

  it.each(SETTINGS_CATALOG.map((setting) => [setting.id, setting] as const))(
    "%s sits in a section its group declares",
    (_id, setting) => {
      const group = SETTINGS_GROUPS.find((g) => g.id === setting.group);

      expect(group?.sections).toContain(setting.section);
    },
  );

  it("has no empty section", () => {
    const empty = SETTINGS_GROUPS.flatMap((group) =>
      group_sections(group)
        .filter((section) => section.entries.length === 0)
        .map((section) => `${group.label} ▸ ${section.name}`),
    );

    expect(empty).toEqual([]);
  });

  it("does not repeat a label inside one group", () => {
    const repeated = SETTINGS_GROUPS.flatMap((group) => {
      const labels = group.entries.map((entry) => entry.label);
      return labels
        .filter((label, index) => labels.indexOf(label) !== index)
        .map((label) => `${group.label} ▸ ${label}`);
    });

    expect(repeated).toEqual([]);
  });

  it("explains every conditional setting when it is unavailable", () => {
    const unexplained = SETTINGS_CATALOG.filter(
      (setting) => setting.enabled_when && !setting.disabled_hint,
    ).map((setting) => setting.id);

    expect(unexplained).toEqual([]);
  });

  it("writes labels in title case", () => {
    const small_words = new Set([
      "a",
      "and",
      "by",
      "for",
      "in",
      "of",
      "on",
      "per",
      "to",
      "the",
      "with",
    ]);
    const lowercase_names = new Set(["rumdl"]);
    const offenders = SETTINGS_CATALOG.filter((setting) =>
      setting.label
        .split(/[\s/]+/)
        .some(
          (word, index) =>
            /^[a-z]/.test(word) &&
            !lowercase_names.has(word) &&
            (index === 0 || !small_words.has(word)),
        ),
    ).map((setting) => setting.label);

    expect(offenders).toEqual([]);
  });
});
