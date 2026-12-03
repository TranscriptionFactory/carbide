import {
  GLOBAL_ONLY_SETTING_KEYS,
  type SettingsCategory,
} from "$lib/shared/types/editor_settings";
import { fuzzy_score_fields } from "$lib/shared/utils/fuzzy_score";
import type {
  CatalogSetting,
  SettingEntry,
  SettingKey,
  SettingsGroup,
} from "$lib/features/settings/domain/settings_schema";
import { AI_SETTINGS } from "$lib/features/settings/domain/catalog/ai";
import { APPEARANCE_SETTINGS } from "$lib/features/settings/domain/catalog/appearance";
import { EDITOR_SETTINGS } from "$lib/features/settings/domain/catalog/editor";
import { FILES_SETTINGS } from "$lib/features/settings/domain/catalog/files";
import { GENERAL_SETTINGS } from "$lib/features/settings/domain/catalog/general";
import { GIT_SETTINGS } from "$lib/features/settings/domain/catalog/git";
import { KEYBOARD_SETTINGS } from "$lib/features/settings/domain/catalog/keyboard";
import { LINKS_SETTINGS } from "$lib/features/settings/domain/catalog/links";
import { TERMINAL_SETTINGS } from "$lib/features/settings/domain/catalog/terminal";
import { TOOLS_SETTINGS } from "$lib/features/settings/domain/catalog/tools";

export const SETTINGS_GROUPS: readonly SettingsGroup[] = [
  {
    id: "general",
    label: "General",
    sections: ["Startup & window", "Saving", "Tabs"],
    entries: GENERAL_SETTINGS,
  },
  {
    id: "appearance",
    label: "Appearance",
    sections: ["Theme", "Layout", "Sidebar", "File tree"],
    entries: APPEARANCE_SETTINGS,
  },
  {
    id: "editor",
    label: "Editor",
    sections: [
      "Layout",
      "Markdown display",
      "Writing aids",
      "Links",
      "Spacing",
      "Code blocks",
      "Blockquotes",
      "Dividers",
      "Colors & lines",
    ],
    entries: EDITOR_SETTINGS,
  },
  {
    id: "files",
    label: "Files & Documents",
    sections: [
      "New notes",
      "Daily notes",
      "Vault contents",
      "PDF viewer",
      "EPUB reader",
      "Other viewers",
    ],
    entries: FILES_SETTINGS,
  },
  {
    id: "links",
    label: "Links & Search",
    sections: [
      "Search",
      "Suggested links",
      "Missing-link notices",
      "Smart link rules",
      "Embeddings",
      "Graph layout",
      "References",
    ],
    entries: LINKS_SETTINGS,
  },
  {
    id: "ai",
    label: "AI",
    sections: [
      "General",
      "Providers",
      "Inline AI",
      "Chat",
      "Generated descriptions",
      "Context for inline AI and descriptions",
      "Agent",
      "MCP server",
    ],
    entries: AI_SETTINGS,
  },
  {
    id: "keyboard",
    label: "Keyboard",
    sections: ["Navigation", "Shortcuts"],
    entries: KEYBOARD_SETTINGS,
  },
  {
    id: "git",
    label: "Git",
    sections: ["Remote", "Auto-commit", "Sync"],
    entries: GIT_SETTINGS,
  },
  {
    id: "terminal",
    label: "Terminal",
    sections: ["Shell", "Font", "Cursor", "Colors"],
    entries: TERMINAL_SETTINGS,
  },
  {
    id: "tools",
    label: "Tools & Maintenance",
    sections: [
      "Installed tools",
      "Markdown linting",
      "Markdown language server",
      "Storage",
    ],
    entries: TOOLS_SETTINGS,
  },
];

export const SETTINGS_CATALOG: readonly CatalogSetting[] =
  SETTINGS_GROUPS.flatMap((group) =>
    group.entries.map((entry) => ({
      ...entry,
      group: group.id,
      group_label: group.label,
    })),
  );

export const EXTERNALLY_EDITED_SETTING_KEYS: readonly SettingKey[] = [
  "file_tree_mode",
  "graph_group_mode",
  "graph_group_order",
  "pdf_export",
  "recents_period",
  "recents_show_non_markdown",
  "recents_sort",
];

const LEGACY_CATEGORY_GROUPS: Record<string, SettingsCategory> = {
  theme: "appearance",
  sidebar: "appearance",
  documents: "files",
  graph: "links",
  semantic: "links",
  mcp: "ai",
  storage: "tools",
  toolchain: "tools",
  hotkeys: "keyboard",
};

export function find_setting(id: string): CatalogSetting | undefined {
  return SETTINGS_CATALOG.find((setting) => setting.id === id);
}

export function find_settings_group(id: SettingsCategory): SettingsGroup {
  const group = SETTINGS_GROUPS.find((candidate) => candidate.id === id);
  if (!group) throw new Error(`Unknown settings group: ${id}`);
  return group;
}

export function is_settings_group_id(value: string): value is SettingsCategory {
  return SETTINGS_GROUPS.some((group) => group.id === value);
}

export function resolve_settings_category(
  value: string,
): SettingsCategory | null {
  if (is_settings_group_id(value)) return value;
  return LEGACY_CATEGORY_GROUPS[value] ?? null;
}

export type SettingsSection = {
  name: string;
  entries: readonly SettingEntry[];
};

export function group_sections(group: SettingsGroup): SettingsSection[] {
  return group.sections.map((name) => ({
    name,
    entries: group.entries.filter((entry) => entry.section === name),
  }));
}

export function setting_location(setting: CatalogSetting): string {
  return `${setting.group_label} ▸ ${setting.section}`;
}

const GLOBAL_KEYS = new Set<SettingKey>(GLOBAL_ONLY_SETTING_KEYS);

export function is_vault_scoped(setting: SettingEntry): boolean {
  if (setting.id === "git_remote_url") return true;
  return setting.key !== undefined && !GLOBAL_KEYS.has(setting.key);
}

export type SettingSearchHit = { setting: CatalogSetting; score: number };

export function search_settings_catalog(query: string): SettingSearchHit[] {
  const q = query.trim();
  if (!q) return [];

  return SETTINGS_CATALOG.map((setting) => ({
    setting,
    score: fuzzy_score_fields(q, [
      setting.label,
      ...setting.keywords,
      setting.description,
      setting.group_label,
      setting.section,
    ]),
  }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score);
}
