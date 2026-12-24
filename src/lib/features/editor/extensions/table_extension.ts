import { keymap } from "prosemirror-keymap";
import { chainCommands } from "prosemirror-commands";
import { TextSelection, type Command, type Plugin } from "prosemirror-state";
import {
  addRowAfter,
  cellAround,
  goToNextCell,
  selectionCell,
  tableEditing,
} from "prosemirror-tables";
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

// Markdown keeps the alignment of a column in the header row, so a new cell
// takes it from there.
const add_row_and_enter_it: Command = (state, dispatch) =>
  addRowAfter(
    state,
    dispatch &&
      ((tr) => {
        const $cell = selectionCell(state);
        const row_pos = $cell.after();
        const header = $cell.node(-1).firstChild;
        let cell_pos = row_pos + 1;
        tr.doc.nodeAt(row_pos)?.forEach((cell, _offset, column) => {
          const alignment: unknown =
            header?.maybeChild(column)?.attrs["alignment"];
          tr.setNodeMarkup(cell_pos, undefined, { ...cell.attrs, alignment });
          cell_pos += cell.nodeSize;
        });
        const $row_start = tr.doc.resolve(row_pos + 1);
        const target = TextSelection.findFrom($row_start, 1, true);
        if (target) tr.setSelection(target);
        dispatch(tr.scrollIntoView());
      }),
  );

export function create_table_enter_plugin(): Plugin {
  return keymap({
    Enter: insert_cell_line_break,
    "Shift-Enter": insert_cell_line_break,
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
      Tab: chainCommands(goToNextCell(1), add_row_and_enter_it),
      "Shift-Tab": goToNextCell(-1),
    }),
    tableEditing({ allowTableNodeSelection: true }),
    create_table_toolbar_prose_plugin(),
  ];

  return { plugins };
}
