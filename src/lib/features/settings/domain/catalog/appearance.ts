import {
  select,
  slot,
  toggle,
  type SettingEntry,
} from "$lib/features/settings/domain/settings_schema";
import {
  type FileTreeBlurbPosition,
  type FileTreeStyle,
  type OutlineMode,
  type PanelStyle,
  type TabStyle,
} from "$lib/shared/types/editor_settings";
import type { SettingOption } from "$lib/features/settings/domain/settings_schema";

const OUTLINE_MODE_OPTIONS: SettingOption<OutlineMode>[] = [
  { value: "rail", label: "Sidebar" },
  { value: "docked", label: "Docked" },
];

const PANEL_STYLE_OPTIONS: SettingOption<PanelStyle>[] = [
  { value: "floating", label: "Floating" },
  { value: "flush", label: "Flush" },
];

const TAB_STYLE_OPTIONS: SettingOption<TabStyle>[] = [
  { value: "connected", label: "Connected" },
  { value: "pill", label: "Pill" },
];

const FILE_TREE_STYLE_OPTIONS: SettingOption<FileTreeStyle>[] = [
  { value: "default", label: "Default" },
  { value: "airy_minimal", label: "Airy Minimal" },
  { value: "compact", label: "Compact" },
  { value: "macos_finder", label: "macOS Finder" },
  { value: "refined", label: "Refined" },
];

const FILE_TREE_BLURB_POSITION_OPTIONS: SettingOption<FileTreeBlurbPosition>[] =
  [
    { value: "caption", label: "Caption" },
    { value: "heading", label: "Heading" },
  ];

export const APPEARANCE_SETTINGS: SettingEntry[] = [
  slot("theme", {
    section: "Theme",
    label: "Theme",
    description:
      "Choose, create, and edit themes, and pick which theme follows the system light and dark modes",
    keywords: [
      "theme",
      "color",
      "colors",
      "dark",
      "light",
      "appearance",
      "font",
      "scheme",
    ],
  }),
  select("panel_style", {
    section: "Theme",
    label: "Panel Style",
    description:
      "Draw side bars, editor, and bottom panel as separated cards, or flush against each other with borders",
    keywords: ["panel", "layout", "floating", "flush", "card", "gap", "radius"],
    options: PANEL_STYLE_OPTIONS,
    width: "w-28",
  }),
  select("tab_style", {
    section: "Theme",
    label: "Tab Style",
    description: "Tabs joined to the editor, or separate rounded pill buttons",
    keywords: ["tab", "tabs", "connected", "pill", "rounded", "appearance"],
    options: TAB_STYLE_OPTIONS,
    width: "w-28",
  }),
  slot("sidebar_views", {
    key: "sidebar_views_config",
    section: "Sidebar",
    label: "Activity Bar Views",
    description: "Show, hide, and reorder the views in the activity bar",
    keywords: [
      "activity bar",
      "sidebar",
      "views",
      "icons",
      "reorder",
      "hide",
      "show",
    ],
  }),
  select("outline_mode", {
    section: "Sidebar",
    label: "Outline Position",
    description:
      "Show outline as a floating panel over the editor, in the sidebar rail, or docked as a resizable pane",
    keywords: [
      "outline",
      "position",
      "sidebar",
      "rail",
      "panel",
      "docked",
      "pane",
    ],
    options: OUTLINE_MODE_OPTIONS,
    width: "w-28",
  }),
  select("file_tree_style", {
    section: "File tree",
    label: "File Tree Style",
    description: "Visual style for the sidebar file explorer",
    keywords: [
      "file",
      "tree",
      "explorer",
      "sidebar",
      "style",
      "minimal",
      "airy",
      "compact",
      "finder",
      "macos",
      "refined",
      "vscode",
      "appearance",
    ],
    options: FILE_TREE_STYLE_OPTIONS,
    width: "w-40",
  }),
  toggle("file_tree_show_blurb", {
    section: "File tree",
    label: "Show File Blurb",
    description: "Display a secondary line with a note description or preview",
    keywords: [
      "file",
      "tree",
      "blurb",
      "description",
      "preview",
      "caption",
      "subtitle",
      "two-line",
    ],
  }),
  select("file_tree_blurb_position", {
    section: "File tree",
    label: "Blurb Position",
    description:
      "Whether the blurb is a caption below or heading above the filename",
    keywords: [
      "file",
      "tree",
      "blurb",
      "position",
      "caption",
      "heading",
      "layout",
    ],
    options: FILE_TREE_BLURB_POSITION_OPTIONS,
    width: "w-28",
    enabled_when: (settings) => settings.file_tree_show_blurb,
    disabled_hint: "Turn on Show File Blurb to use this.",
  }),
  toggle("file_tree_show_linked_sources", {
    section: "File tree",
    label: "Show Linked Sources",
    description: "Show the @linked folder in the file explorer",
    keywords: [
      "file",
      "tree",
      "linked",
      "sources",
      "folder",
      "reference",
      "explorer",
    ],
  }),
];
