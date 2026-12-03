import {
  slot,
  toggle,
  type SettingEntry,
} from "$lib/features/settings/domain/settings_schema";

export const KEYBOARD_SETTINGS: SettingEntry[] = [
  toggle("vim_nav_enabled", {
    section: "Navigation",
    label: "Vim-Style Navigation",
    description:
      "Use vim keybindings (hjkl, gg, G) for navigating the file tree, tabs, and outline. Press ? to see all bindings.",
    keywords: ["vim", "navigation", "keyboard", "keybinding", "hjkl", "modal"],
  }),
  slot("hotkeys", {
    section: "Shortcuts",
    label: "Keyboard Shortcuts",
    description: "View, change, and reset the shortcut for every command",
    keywords: [
      "hotkeys",
      "shortcuts",
      "keybindings",
      "keys",
      "bindings",
      "rebind",
    ],
  }),
];
