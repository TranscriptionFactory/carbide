import {
  numeric_options,
  select,
  slider,
  toggle,
  type SettingEntry,
} from "$lib/features/settings/domain/settings_schema";

const TAB_COUNT_OPTIONS = numeric_options([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);

export const GENERAL_SETTINGS: SettingEntry[] = [
  select("max_open_tabs", {
    section: "Tabs",
    label: "Max Open Tabs",
    description: "Limit the number of tabs for better performance",
    keywords: ["tabs", "limit", "max", "open", "performance", "editor"],
    options: TAB_COUNT_OPTIONS,
    width: "w-20",
    resettable: true,
  }),
  toggle("autosave_enabled", {
    section: "Saving",
    label: "Autosave",
    description: "Automatically save Markdown notes after edits",
    keywords: [
      "autosave",
      "auto save",
      "save",
      "automatic",
      "draft",
      "unsaved",
    ],
  }),
  slider("autosave_delay_ms", {
    section: "Saving",
    label: "Autosave Delay",
    description: "Delay before automatically saving after edits",
    keywords: [
      "autosave",
      "delay",
      "time",
      "save",
      "automatic",
      "performance",
      "interval",
    ],
    min: 500,
    max: 10000,
    step: 100,
    unit: "ms",
    enabled_when: (settings) => settings.autosave_enabled,
    disabled_hint: "Turn on Autosave to set a delay.",
    resettable: true,
  }),
  toggle("close_to_tray", {
    section: "Startup & window",
    label: "Keep Running in Menu Bar",
    description:
      "Closing the window hides Carbide to the menu bar instead of quitting, keeping the MCP server running",
    keywords: [
      "tray",
      "menu bar",
      "close",
      "hide",
      "quit",
      "background",
      "headless",
      "window",
      "minimize",
    ],
  }),
  toggle("show_vault_dashboard_on_open", {
    section: "Startup & window",
    label: "Show Vault Dashboard on Open",
    description:
      "Open the vault dashboard automatically when a vault is opened",
    keywords: ["vault", "dashboard", "overview", "open", "startup", "switch"],
  }),
  toggle("lint_format_on_save", {
    section: "Saving",
    label: "Format on Save",
    description: "Automatically format the current markdown file when saving",
    keywords: ["lint", "format", "save", "auto", "markdown", "prettier"],
  }),
];
