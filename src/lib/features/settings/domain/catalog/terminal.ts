import {
  numeric_options,
  select,
  slider,
  text,
  toggle,
  type SettingEntry,
} from "$lib/features/settings/domain/settings_schema";
import type {
  TerminalCursorStyle,
  TerminalFontWeight,
} from "$lib/shared/types/editor_settings";
import type { SettingOption } from "$lib/features/settings/domain/settings_schema";

const TERMINAL_FONT_SIZE_OPTIONS = numeric_options(
  [11, 12, 13, 14, 15, 16, 18],
  (n) => `${String(n)} px`,
);

const TERMINAL_FONT_WEIGHT_OPTIONS: SettingOption<TerminalFontWeight>[] = [
  { value: "normal", label: "Normal" },
  { value: "bold", label: "Bold" },
  { value: "100", label: "100" },
  { value: "200", label: "200" },
  { value: "300", label: "300" },
  { value: "400", label: "400" },
  { value: "500", label: "500" },
  { value: "600", label: "600" },
  { value: "700", label: "700" },
  { value: "800", label: "800" },
  { value: "900", label: "900" },
];

const TERMINAL_CURSOR_STYLE_OPTIONS: SettingOption<TerminalCursorStyle>[] = [
  { value: "block", label: "Block" },
  { value: "underline", label: "Underline" },
  { value: "bar", label: "Bar" },
];

const TERMINAL_SCROLLBACK_OPTIONS = numeric_options(
  [100, 500, 1000, 2000, 5000, 10000],
  (n) => (n >= 1000 ? `${String(n / 1000)}k` : String(n)),
);

export const TERMINAL_SETTINGS: SettingEntry[] = [
  text("terminal_shell_path", {
    section: "Shell",
    label: "Shell Path",
    description: "Path to the shell executable used by the terminal",
    keywords: ["terminal", "shell", "zsh", "bash", "path", "command", "pty"],
    placeholder: "/bin/zsh",
    resettable: true,
  }),
  select("terminal_font_size_px", {
    section: "Font",
    label: "Font Size",
    description: "Text size used by the embedded terminal",
    keywords: ["terminal", "font", "size", "text", "xterm"],
    options: TERMINAL_FONT_SIZE_OPTIONS,
    width: "w-24",
    resettable: true,
  }),
  toggle("terminal_cursor_blink", {
    section: "Cursor",
    label: "Cursor Blink",
    description: "Animate the terminal cursor while focused",
    keywords: ["terminal", "cursor", "blink", "caret"],
  }),
  toggle("terminal_follow_active_vault", {
    section: "Shell",
    label: "Follow Active Vault",
    description:
      "Respawn the terminal in the active vault when switching vaults",
    keywords: ["terminal", "vault", "cwd", "working directory", "follow"],
  }),
  text("terminal_background_color", {
    section: "Colors",
    label: "Background Color",
    description: "Custom terminal background color (empty = theme default)",
    keywords: ["terminal", "background", "color", "custom", "theme"],
    placeholder: "e.g. #1e1e2e",
    resettable: true,
  }),
  text("terminal_foreground_color", {
    section: "Colors",
    label: "Text Color",
    description: "Custom terminal text color (empty = theme default)",
    keywords: ["terminal", "foreground", "text", "color", "custom", "theme"],
    placeholder: "e.g. #cdd6f4",
    resettable: true,
  }),
  text("terminal_font_family", {
    section: "Font",
    label: "Font Family",
    description: "Custom font family (empty = system monospace)",
    keywords: ["terminal", "font", "family", "monospace", "typeface"],
    placeholder: "e.g. Fira Code, monospace",
    resettable: true,
  }),
  select("terminal_font_weight", {
    section: "Font",
    label: "Font Weight",
    description: "Weight for normal terminal text",
    keywords: ["terminal", "font", "weight", "normal", "thin"],
    options: TERMINAL_FONT_WEIGHT_OPTIONS,
    width: "w-28",
    resettable: true,
  }),
  select("terminal_font_weight_bold", {
    section: "Font",
    label: "Bold Weight",
    description: "Weight used for bold text in the terminal",
    keywords: ["terminal", "font", "weight", "bold"],
    options: TERMINAL_FONT_WEIGHT_OPTIONS,
    width: "w-28",
    resettable: true,
  }),
  slider("terminal_line_height", {
    section: "Font",
    label: "Line Height",
    description: "Line height multiplier for terminal text",
    keywords: ["terminal", "line", "height", "spacing"],
    min: 1,
    max: 2,
    step: 0.1,
    decimals: 1,
    resettable: true,
  }),
  select("terminal_cursor_style", {
    section: "Cursor",
    label: "Cursor Style",
    description: "Shape of the terminal cursor",
    keywords: ["terminal", "cursor", "style", "block", "underline", "bar"],
    options: TERMINAL_CURSOR_STYLE_OPTIONS,
    width: "w-28",
    resettable: true,
  }),
  select("terminal_scrollback", {
    section: "Shell",
    label: "Scrollback Lines",
    description: "Number of lines retained in the scrollback buffer",
    keywords: ["terminal", "scrollback", "buffer", "history", "lines"],
    options: TERMINAL_SCROLLBACK_OPTIONS,
    width: "w-24",
    resettable: true,
  }),
];
