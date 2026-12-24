import type {
  EditorSettings,
  LintFormatter,
  MarkdownLspProvider,
} from "$lib/shared/types/editor_settings";
import {
  select,
  slot,
  text,
  textarea,
  toggle,
  type SettingEntry,
  type SettingOption,
} from "$lib/features/settings/domain/settings_schema";
import {
  is_output_file_provider,
  iwe_transforms_off_notice,
} from "$lib/features/markdown_lsp";

const LINT_FORMATTER_OPTIONS: SettingOption<LintFormatter>[] = [
  { value: "prettier", label: "Prettier" },
  { value: "rumdl", label: "rumdl" },
];

const MARKDOWN_LSP_PROVIDER_OPTIONS: SettingOption<MarkdownLspProvider>[] = [
  { value: "iwes", label: "IWE" },
  { value: "markdown_oxide", label: "Markdown Oxide" },
  { value: "marksman", label: "Marksman" },
];

const LSP_BINARY_PLACEHOLDERS: Record<MarkdownLspProvider, string> = {
  iwes: "/usr/local/bin/iwes",
  markdown_oxide: "/usr/local/bin/markdown-oxide",
  marksman: "/usr/local/bin/marksman",
};

function lsp_binary_placeholder(settings: EditorSettings): string {
  return LSP_BINARY_PLACEHOLDERS[settings.markdown_lsp_provider];
}

function iwe_provider_options(
  settings: EditorSettings,
): SettingOption<string>[] {
  return [
    { value: "auto", label: "Auto (use default)" },
    ...settings.ai_providers
      .filter(
        (provider) =>
          provider.transport.kind === "cli" &&
          !is_output_file_provider(provider),
      )
      .map((provider) => ({ value: provider.id, label: provider.name })),
  ];
}

export const TOOLS_SETTINGS: SettingEntry[] = [
  slot("disk_usage", {
    section: "Storage",
    label: "Disk Usage",
    description: "Disk space used by search indexes and embedding models",
    keywords: [
      "storage",
      "disk",
      "usage",
      "size",
      "space",
      "database",
      "index",
    ],
  }),
  slot("orphaned_databases", {
    section: "Storage",
    label: "Orphaned Databases",
    description:
      "Remove search databases left behind by vaults you no longer have",
    keywords: [
      "storage",
      "orphaned",
      "databases",
      "cleanup",
      "removed",
      "vaults",
      "disk",
    ],
  }),
  slot("rebuild_search_index", {
    section: "Storage",
    label: "Rebuild Search Index",
    description: "Re-index all notes in the current vault from scratch",
    keywords: ["search", "index", "rebuild", "reindex", "refresh", "notes"],
  }),
  slot("asset_cache", {
    section: "Storage",
    label: "Asset Cache",
    description:
      "Clear in-memory caches for vault assets, plugins, and Excalidraw files",
    keywords: [
      "cache",
      "assets",
      "purge",
      "clear",
      "memory",
      "plugins",
      "excalidraw",
    ],
  }),
  slot("installed_tools", {
    section: "Installed tools",
    label: "Installed Tools",
    description:
      "External tools are downloaded automatically when needed. Install, retry, or uninstall each tool here.",
    keywords: [
      "tools",
      "install",
      "uninstall",
      "download",
      "binary",
      "rumdl",
      "marksman",
      "iwe",
      "toolchain",
    ],
  }),
  toggle("lint_enabled", {
    section: "Markdown linting",
    label: "Enable Markdown Linting",
    description:
      "Run rumdl in the background to check markdown files for style and formatting issues",
    keywords: [
      "lint",
      "markdown",
      "rumdl",
      "check",
      "style",
      "format",
      "diagnostics",
    ],
  }),
  select("lint_formatter", {
    section: "Markdown linting",
    label: "Formatter",
    description: "Which tool to use for markdown formatting",
    keywords: ["lint", "formatter", "format", "prettier", "rumdl", "markdown"],
    options: LINT_FORMATTER_OPTIONS,
    resettable: true,
  }),
  textarea("lint_rules_toml", {
    section: "Markdown linting",
    label: "Rule Overrides (TOML)",
    description:
      "Custom rumdl rule configuration in TOML format, merged with defaults",
    keywords: [
      "lint",
      "rules",
      "toml",
      "config",
      "rumdl",
      "override",
      "custom",
    ],
    placeholder: "MD013 = false\nMD040 = true",
  }),
  text("rumdl_binary_path", {
    section: "Markdown linting",
    label: "rumdl Binary Path",
    description:
      "Custom path to the rumdl binary. Leave empty to auto-download",
    keywords: ["rumdl", "lint", "binary", "path", "executable", "markdown"],
    placeholder: "/usr/local/bin/rumdl",
    width: "w-64",
  }),
  toggle("markdown_lsp_enabled", {
    section: "Markdown language server",
    label: "Enable Markdown Language Server",
    description:
      "Enable a language server for wiki-link completion, go-to-definition, hover, code actions, and diagnostics",
    keywords: [
      "markdown_lsp",
      "lsp",
      "language",
      "server",
      "markdown",
      "completion",
      "diagnostics",
    ],
  }),
  select("markdown_lsp_provider", {
    section: "Markdown language server",
    label: "Language Server Provider",
    description:
      "IWE adds graph transformations (extract, inline, restructure sections). Marksman provides standard markdown LSP features.",
    keywords: [
      "markdown",
      "lsp",
      "provider",
      "iwes",
      "iwe",
      "markdown-oxide",
      "moxide",
      "marksman",
      "language",
      "server",
    ],
    options: MARKDOWN_LSP_PROVIDER_OPTIONS,
    width: "w-48",
  }),
  text("markdown_lsp_binary_path", {
    section: "Markdown language server",
    label: "Language Server Binary Path",
    description:
      "Custom path to the LSP binary. Leave empty to auto-detect from PATH or toolchain",
    keywords: ["marksman", "iwes", "lsp", "binary", "path", "executable"],
    placeholder: lsp_binary_placeholder,
    width: "w-64",
  }),
  select("iwe_ai_provider_id", {
    section: "Markdown language server",
    label: "IWE Transform Provider",
    description:
      "AI provider for IWE transform actions (rewrite, summarize, expand, etc.)",
    keywords: [
      "iwe",
      "ai",
      "provider",
      "transform",
      "rewrite",
      "summarize",
      "expand",
      "lsp",
    ],
    options: iwe_provider_options,
    notice: iwe_transforms_off_notice,
    resettable: true,
    width: "w-48",
    enabled_when: (settings) =>
      settings.markdown_lsp_provider === "iwes" && settings.ai_enabled,
    disabled_hint:
      "Used only when the language server provider is IWE and AI is enabled.",
  }),
  slot("lsp_config_file", {
    section: "Markdown language server",
    label: "Language Server Config File",
    description:
      "Reveal or reset the config file of the selected language server",
    keywords: [
      "lsp",
      "language server",
      "config",
      "file",
      "reveal",
      "reset",
      "iwe",
    ],
  }),
];
