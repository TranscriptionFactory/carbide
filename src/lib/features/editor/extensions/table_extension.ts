import { keymap } from "prosemirror-keymap";
import { TextSelection, type Command, type Plugin } from "prosemirror-state";
import { cellAround, goToNextCell, tableEditing } from "prosemirror-tables";
import { create_table_toolbar_prose_plugin } from "../adapters/table_toolbar_plugin";
import { create_cell_line_break } from "../adapters/pm_to_mdast";
import type { EditorExtension } from "./types";

const insert_cell_line_break: Command = (state, dispatch) => {
  const { selection } = state;
  if (!(selection instanceof TextSelection)) return false;
  const cell = cellAround(selection.$from);
  if (!cell || cellAround(selection.$to)?.pos !== cell.pos) return false;
  dispatch?.(
    state.tr
      .replaceSelectionWith(create_cell_line_break(), false)
      .scrollIntoView(),
  );
  return true;
};

export function create_table_enter_plugin(): Plugin {
  return keymap({ Enter: insert_cell_line_break });
}

export function create_table_extension(): EditorExtension {
  const plugins: Plugin[] = [
    keymap({
      Tab: goToNextCell(1),
      "Shift-Tab": goToNextCell(-1),
    }),
    tableEditing({ allowTableNodeSelection: true }),
    create_table_toolbar_prose_plugin(),
  ];

  return { plugins };
}
