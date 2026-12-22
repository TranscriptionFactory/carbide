import { keymap } from "prosemirror-keymap";
import { TextSelection, type Command, type Plugin } from "prosemirror-state";
import { cellAround, goToNextCell, tableEditing } from "prosemirror-tables";
import type { Node as PmNode } from "prosemirror-model";
import { is_inline_html_break } from "$lib/shared/html";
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

function is_line_break(node: PmNode): boolean {
  return (
    node.type.name === "raw_inline" &&
    is_inline_html_break(String(node.attrs["value"]))
  );
}

// ProseMirror selects an adjacent selectable atom on a horizontal arrow key, and
// the next typed character replaces the selection. A selected <br> has almost no
// visible sign, so the cursor crosses it as it crosses a character.
function cross_cell_line_break(dir: -1 | 1): Command {
  return (state, dispatch) => {
    const { selection } = state;
    if (!(selection instanceof TextSelection) || !selection.empty) return false;
    const { $from } = selection;
    const node = dir < 0 ? $from.nodeBefore : $from.nodeAfter;
    if (!node || !is_line_break(node) || !cellAround($from)) return false;
    dispatch?.(
      state.tr
        .setSelection(
          TextSelection.create(state.doc, $from.pos + dir * node.nodeSize),
        )
        .scrollIntoView(),
    );
    return true;
  };
}

const cross_break_left = cross_cell_line_break(-1);
const cross_break_right = cross_cell_line_break(1);

export function create_table_enter_plugin(): Plugin {
  return keymap({
    Enter: insert_cell_line_break,
    ArrowLeft: cross_break_left,
    "Ctrl-ArrowLeft": cross_break_left,
    "Alt-ArrowLeft": cross_break_left,
    ArrowRight: cross_break_right,
    "Ctrl-ArrowRight": cross_break_right,
    "Alt-ArrowRight": cross_break_right,
  });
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
