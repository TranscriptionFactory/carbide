import type { Mark, ResolvedPos } from "prosemirror-model";
import { TextSelection } from "prosemirror-state";
import type { Command, Transaction } from "prosemirror-state";
import { inline_text } from "./inline_text";
import { schema } from "./schema";

type Range = { from: number; to: number };

function is_code_text($pos: ResolvedPos): boolean {
  const beside = [$pos.nodeBefore, $pos.nodeAfter];
  return beside.every(
    (node) => node && schema.marks.code_inline.isInSet(node.marks),
  );
}

// Markdown does not show spaces beside a line end, and two of them before it
// make a hard break.
function spaces_around($pos: ResolvedPos): Range {
  if (is_code_text($pos)) return { from: $pos.pos, to: $pos.pos };
  const text = inline_text($pos.parent);
  const before = text.slice(0, $pos.parentOffset);
  const after = text.slice($pos.parentOffset);
  return {
    from: $pos.pos - (before.length - before.replace(/[ \t]+$/, "").length),
    to: $pos.pos + (after.length - after.replace(/^[ \t]+/, "").length),
  };
}

function marks_across($pos: ResolvedPos): readonly Mark[] {
  const after = $pos.nodeAfter?.marks ?? [];
  return ($pos.nodeBefore?.marks ?? []).filter((mark) => mark.isInSet(after));
}

// A second line end makes a blank line, which starts a new paragraph in
// Markdown. The line end before the cursor becomes that split.
function break_paragraph(tr: Transaction, $cursor: ResolvedPos): void {
  const { from, to } = spaces_around($cursor);
  const marks = marks_across($cursor);
  const start = $cursor.start();
  const line_end = inline_text($cursor.parent)[from - start - 1];
  tr.delete(from, to);
  if (from === start) {
    tr.split(from);
  } else if (line_end === "\n") {
    tr.delete(from - 1, from).split(from - 1);
  } else {
    tr.insert(from, schema.text("\n", marks));
  }
}

// A heading is one line of Markdown, so the text after the cursor becomes a
// paragraph below it.
function break_heading(tr: Transaction, $cursor: ResolvedPos): void {
  if ($cursor.parentOffset === 0) {
    tr.insert($cursor.before(), schema.nodes.paragraph.create());
    return;
  }
  const { from, to } = spaces_around($cursor);
  tr.delete(from, to).split(from, 1, [{ type: schema.nodes.paragraph }]);
}

export const insert_line_break: Command = (state, dispatch) => {
  if (!(state.selection instanceof TextSelection)) return false;
  const tr = state.tr.deleteSelection();
  const { $from } = tr.selection;
  const { type } = $from.parent;

  if (type === schema.nodes.paragraph) break_paragraph(tr, $from);
  else if (type === schema.nodes.heading) break_heading(tr, $from);
  else if (type.spec.code) tr.insertText("\n");
  else return false;

  dispatch?.(tr.scrollIntoView());
  return true;
};
