import { ACTION_IDS } from "$lib/app";
import { format_hotkey_for_display } from "$lib/features/hotkey";
import type { FormattingCommand } from "../adapters/formatting_toolbar_commands";

export const FIXED_EDITOR_KEYS: Partial<Record<FormattingCommand, string>> = {
  undo: "CmdOrCtrl+Z",
  redo: "CmdOrCtrl+Shift+Z",
  bold: "CmdOrCtrl+B",
  italic: "CmdOrCtrl+I",
  strikethrough: "CmdOrCtrl+Shift+X",
  code: "CmdOrCtrl+E",
  highlight: "CmdOrCtrl+Alt+H",
  heading1: "CmdOrCtrl+Shift+1",
  heading2: "CmdOrCtrl+Shift+2",
  heading3: "CmdOrCtrl+Shift+3",
};

const BINDABLE_ACTIONS: Partial<Record<FormattingCommand, string>> = {
  link: ACTION_IDS.editor_edit_link,
  code_block: ACTION_IDS.editor_turn_into_code_block,
};

export function shortcut_hint(
  command: FormattingCommand,
  get_hotkey_label: (action_id: string) => string | null,
): string | null {
  const action_id = BINDABLE_ACTIONS[command];
  if (action_id) return get_hotkey_label(action_id);
  const key = FIXED_EDITOR_KEYS[command];
  return key ? format_hotkey_for_display(key) : null;
}
