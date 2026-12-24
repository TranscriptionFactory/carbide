import {
  AllSelection,
  Plugin,
  PluginKey,
  TextSelection,
} from "prosemirror-state";
import type { EditorState } from "prosemirror-state";
import { toggleMark } from "prosemirror-commands";
import { Fragment } from "prosemirror-model";
import type {
  Mark,
  MarkType,
  Node as ProseNode,
  NodeType,
  ResolvedPos,
} from "prosemirror-model";
import type { EditorView } from "prosemirror-view";
import { code_block_from_blocks } from "./inline_source_text";
import { inline_text } from "./inline_text";
import { schema } from "./schema";

type BracketedSelection = { from: number; to: number };

const paired_delimiter_plugin_key = new PluginKey<BracketedSelection | null>(
  "paired-delimiter",
);

export const CLOSING_DELIMITER_TYPED_META = "closing-delimiter-typed";

const OPENING_DELIMITERS = new Map<string, string>([
  ["[", "]"],
  ["(", ")"],
  ["{", "}"],
]);

const CLOSING_DELIMITERS = new Set<string>(
  Array.from(OPENING_DELIMITERS.values()),
);

const SELF_PAIRING_DELIMITERS = new Set<string>(["`", "*", '"', "'"]);

const WRAPPING_DELIMITERS = new Set<string>([
  ...SELF_PAIRING_DELIMITERS,
  ...OPENING_DELIMITERS.keys(),
]);

const MARK_TOGGLE_DELIMITERS = new Map<string, MarkType>([
  ["~", schema.marks.strikethrough],
  ["=", schema.marks.highlight],
]);

// True for a character that acts on the selected text instead of replacing it.
export function is_selection_delimiter(
  state: EditorState,
  from: number,
  to: number,
  text: string,
): boolean {
  if (from !== to) {
    return WRAPPING_DELIMITERS.has(text) || MARK_TOGGLE_DELIMITERS.has(text);
  }
  return (
    text === "[" && paired_delimiter_plugin_key.getState(state)?.to === from
  );
}

function is_source(node: ProseNode | null): boolean {
  return node !== null && Boolean(schema.marks.md_source.isInSet(node.marks));
}

function touches_source(doc: ProseNode, from: number, to: number): boolean {
  return (
    is_source(doc.resolve(from).nodeAfter) ||
    is_source(doc.resolve(to).nodeBefore)
  );
}

function can_handle_text_input(
  view: EditorView,
  from: number,
  to: number,
): boolean {
  const $from = view.state.doc.resolve(from);
  const $to = view.state.doc.resolve(to);

  if (!$from.parent.isTextblock || !$to.parent.isTextblock) return false;
  if ($from.parent !== $to.parent) return false;

  return $from.parent.type.name !== "code_block";
}

function is_cross_block(view: EditorView, from: number, to: number): boolean {
  const $from = view.state.doc.resolve(from);
  const $to = view.state.doc.resolve(to);
  return $from.parent !== $to.parent;
}

function handle_cross_block_input(view: EditorView, text: string): boolean {
  const mark_type = MARK_TOGGLE_DELIMITERS.get(text);
  if (mark_type) {
    return toggleMark(mark_type)(view.state, (tr) => {
      view.dispatch(tr);
    });
  }
  return WRAPPING_DELIMITERS.has(text);
}

function surrounding_text(view: EditorView, from: number) {
  return {
    before: view.state.doc.textBetween(Math.max(0, from - 1), from, "", ""),
    after: view.state.doc.textBetween(
      from,
      Math.min(view.state.doc.content.size, from + 2),
      "",
      "",
    ),
  };
}

function move_past_closing(view: EditorView, pos: number): boolean {
  const tr = view.state.tr
    .setSelection(TextSelection.create(view.state.doc, pos))
    .setMeta(CLOSING_DELIMITER_TYPED_META, true);
  view.dispatch(tr);
  return true;
}

function insert_text(
  view: EditorView,
  from: number,
  to: number,
  text: string,
): boolean {
  const tr = view.state.tr.insertText(text, from, to);
  tr.setSelection(TextSelection.create(tr.doc, from + text.length));
  view.dispatch(tr.scrollIntoView());
  return true;
}

function toggle_mark_on_selection(
  view: EditorView,
  from: number,
  to: number,
  mark_type: MarkType,
): boolean {
  const { state } = view;
  const has_mark = state.doc.rangeHasMark(from, to, mark_type);
  const tr = has_mark
    ? state.tr.removeMark(from, to, mark_type)
    : state.tr.addMark(from, to, mark_type.create());
  tr.setSelection(TextSelection.create(tr.doc, from, to));
  view.dispatch(tr.scrollIntoView());
  return true;
}

function shared_marks(doc: ProseNode, from: number, to: number) {
  let shared: readonly Mark[] | null = null;
  doc.nodesBetween(from, to, (node) => {
    if (!node.isInline) return true;
    shared = (shared ?? node.marks).filter((mark) => mark.isInSet(node.marks));
    return false;
  });
  return (shared ?? []) as readonly Mark[];
}

// A delimiter takes the marks that all the selected content has. A link takes a
// delimiter only when it also continues past both ends of the selection. Source
// text takes the delimiter that touches it, so that its run stays whole.
function delimiter_marks(doc: ProseNode, from: number, to: number) {
  const $from = doc.resolve(from);
  const $to = doc.resolve(to);
  const { md_source } = schema.marks;
  const continues_outside = (mark: Mark) =>
    mark.isInSet($from.nodeBefore?.marks ?? []) &&
    mark.isInSet($to.nodeAfter?.marks ?? []);
  const marks = shared_marks(doc, from, to).filter(
    (mark) =>
      mark.type !== md_source &&
      (mark.type.spec.inclusive !== false || continues_outside(mark)),
  );
  const beside = (node: ProseNode | null) =>
    is_source(node) ? md_source.create().addToSet(marks) : marks;
  return { open: beside($from.nodeAfter), close: beside($to.nodeBefore) };
}

function wrap_selection(
  view: EditorView,
  from: number,
  to: number,
  open: string,
  close: string,
): boolean {
  const marks = delimiter_marks(view.state.doc, from, to);
  const tr = view.state.tr
    .insert(to, view.state.schema.text(close, marks.close))
    .insert(from, view.state.schema.text(open, marks.open));
  const caret = to + open.length;
  tr.setSelection(TextSelection.create(tr.doc, caret));
  if (open === "[") {
    tr.setMeta(paired_delimiter_plugin_key, { from, to: caret });
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

function insert_delimiter_pair(
  view: EditorView,
  pos: number,
  open: string,
  close: string,
): boolean {
  const tr = view.state.tr.insertText(`${open}${close}`, pos);
  tr.setSelection(TextSelection.create(tr.doc, pos + open.length));
  view.dispatch(tr.scrollIntoView());
  return true;
}

function insert_wiki_delimiters(
  view: EditorView,
  from: number,
  after: string,
): boolean {
  const replace_from = from - 1;
  const replace_to = after.startsWith("]") ? from + 1 : from;
  const tr = view.state.tr.insertText("[[]]", replace_from, replace_to);
  tr.setSelection(TextSelection.create(tr.doc, replace_from + 2));
  view.dispatch(tr.scrollIntoView());
  return true;
}

function double_brackets(
  view: EditorView,
  { from, to }: BracketedSelection,
): boolean {
  const { doc, schema, tr } = view.state;
  const marks_at = (pos: number) => doc.resolve(pos).nodeAfter?.marks;
  // Source text escapes a literal `[`. The pair is link syntax, so its first
  // bracket takes the place of the backslash.
  const escape_size = doc.textBetween(from, from + 1) === "\\" ? 1 : 0;
  tr.insert(to, schema.text("]", marks_at(to))).replaceWith(
    from,
    from + escape_size,
    schema.text("[", marks_at(from)),
  );
  tr.setSelection(TextSelection.create(tr.doc, to + 1 - escape_size));
  view.dispatch(tr.scrollIntoView());
  return true;
}

// Markdown keeps a space at the edge of a paragraph only as an entity, so a cut
// goes past the spaces beside it. A block with no text left is not cut.
function outside_block_start($pos: ResolvedPos, depth: number): number {
  const text = inline_text($pos.parent, $pos.parentOffset);
  const kept = text.replace(/ +$/, "").length;
  if (kept > 0) return $pos.start() + kept;
  let block_depth = $pos.depth;
  while (block_depth > depth + 1 && $pos.index(block_depth - 1) === 0) {
    block_depth -= 1;
  }
  return $pos.before(block_depth);
}

function outside_block_end($pos: ResolvedPos, depth: number): number {
  const text = inline_text($pos.parent).slice($pos.parentOffset);
  const kept = text.replace(/^ +/, "").length;
  if (kept > 0) return $pos.end() - kept;
  let block_depth = $pos.depth;
  while (
    block_depth > depth + 1 &&
    $pos.indexAfter(block_depth - 1) === $pos.node(block_depth - 1).childCount
  ) {
    block_depth -= 1;
  }
  return $pos.after(block_depth);
}

function code_block_depth($from: ResolvedPos, to: number, type: NodeType) {
  for (let depth = $from.sharedDepth(to); depth >= 0; depth -= 1) {
    const index = $from.index(depth);
    const end = $from.doc.resolve(to).indexAfter(depth);
    if ($from.node(depth).canReplaceWith(index, end, type)) return depth;
  }
  return null;
}

function can_stand_alone(node: ProseNode): boolean {
  if (node.isTextblock || node.isAtom) return true;
  if (!node.type.validContent(node.content)) return false;
  let valid = true;
  node.forEach((child) => {
    valid &&= can_stand_alone(child);
  });
  return valid;
}

function is_in_table($pos: ResolvedPos, depth: number): boolean {
  for (let level = $pos.depth; level > depth; level -= 1) {
    if ($pos.node(level).type.name === "table") return true;
  }
  return false;
}

// The selected text becomes the code block. The text of the same blocks before
// and after it stays in blocks of its own. A selection that cuts a table or
// another block that cannot be cut changes nothing.
function wrap_selection_in_code_block(
  view: EditorView,
  from: number,
  to: number,
): boolean {
  const { state } = view;
  const code_block_type = state.schema.nodes["code_block"];
  if (!code_block_type) return false;

  const $from = state.doc.resolve(from);
  const $to = state.doc.resolve(to);
  const depth = code_block_depth($from, to, code_block_type);
  if (depth === null) return true;

  const { content } = $from.node(depth);
  const origin = $from.start(depth);
  const range_start = $from.before(depth + 1);
  const range_end = $to.after(depth + 1);
  const cut = (start: number, end: number) =>
    start < end ? content.cut(start - origin, end - origin) : Fragment.empty;
  const before = cut(range_start, outside_block_start($from, depth));
  const after = cut(outside_block_end($to, depth), range_end);
  const rest = [...before.content, ...after.content];
  const cuts_table =
    (before.size > 0 && is_in_table($from, depth)) ||
    (after.size > 0 && is_in_table($to, depth));
  if (cuts_table || !rest.every(can_stand_alone)) return true;

  const code_block = code_block_from_blocks(code_block_type, cut(from, to));
  const code_start = range_start + before.size + 1;
  const tr = state.tr.replaceWith(
    range_start,
    range_end,
    before.addToEnd(code_block).append(after),
  );
  tr.setSelection(
    TextSelection.create(
      tr.doc,
      code_start,
      code_start + code_block.content.size,
    ),
  );
  view.dispatch(tr.scrollIntoView());
  return true;
}

export function create_paired_delimiter_prose_plugin(): Plugin {
  return new Plugin<BracketedSelection | null>({
    key: paired_delimiter_plugin_key,
    // The range that the last `[` wrapped, kept while the caret stays at its end.
    state: {
      init: () => null,
      apply(tr, bracketed) {
        const meta = tr.getMeta(paired_delimiter_plugin_key) as
          | BracketedSelection
          | undefined;
        if (meta) return meta;
        if (!bracketed) return null;
        const from = tr.mapping.map(bracketed.from);
        const to = tr.mapping.map(bracketed.to, -1);
        const { empty, head } = tr.selection;
        return empty && head === to ? { from, to } : null;
      },
    },
    props: {
      handleTextInput(view, input_from, input_to, text) {
        // Select All starts and ends outside the text blocks. A delimiter acts
        // on the text in them.
        const on_full_note =
          view.state.selection instanceof AllSelection &&
          is_selection_delimiter(view.state, input_from, input_to, text);
        const { from, to } = on_full_note
          ? TextSelection.between(
              view.state.doc.resolve(input_from),
              view.state.doc.resolve(input_to),
            )
          : { from: input_from, to: input_to };

        if (text === "`" && from !== to) {
          const $from = view.state.doc.resolve(from);
          const $to = view.state.doc.resolve(to);
          if ($from.parent !== $to.parent) {
            return wrap_selection_in_code_block(view, from, to);
          }
        }

        if (from !== to && is_cross_block(view, from, to)) {
          return handle_cross_block_input(view, text);
        }

        if (!can_handle_text_input(view, from, to)) return on_full_note;

        const mark_type = MARK_TOGGLE_DELIMITERS.get(text);
        if (mark_type && from !== to) {
          return touches_source(view.state.doc, from, to)
            ? wrap_selection(view, from, to, text.repeat(2), text.repeat(2))
            : toggle_mark_on_selection(view, from, to, mark_type);
        }

        if (SELF_PAIRING_DELIMITERS.has(text) && from !== to) {
          return wrap_selection(view, from, to, text, text);
        }

        if (CLOSING_DELIMITERS.has(text) && from === to) {
          const { after } = surrounding_text(view, from);
          if (after.startsWith(text)) {
            return move_past_closing(view, from + text.length);
          }
          return false;
        }

        const close = OPENING_DELIMITERS.get(text);
        if (!close) return false;

        if (text === "[" && from === to) {
          const bracketed = paired_delimiter_plugin_key.getState(view.state);
          if (bracketed?.to === from) return double_brackets(view, bracketed);
          const { before, after } = surrounding_text(view, from);
          if (before === "[") {
            return insert_wiki_delimiters(view, from, after);
          }
          return insert_text(view, from, to, text);
        }

        return from === to
          ? insert_delimiter_pair(view, from, text, close)
          : wrap_selection(view, from, to, text, close);
      },
    },
  });
}
