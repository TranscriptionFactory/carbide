import type { Transaction } from "prosemirror-state";
import { EditorState, Selection, TextSelection } from "prosemirror-state";
import type {
  Node as ProseNode,
  NodeRange,
  NodeType,
  ResolvedPos,
} from "prosemirror-model";
import { Fragment } from "prosemirror-model";
import { wrapIn, setBlockType } from "prosemirror-commands";
import { closeHistory } from "prosemirror-history";
import { liftTarget } from "prosemirror-transform";
import { wrapInList, liftListItem } from "prosemirror-schema-list";
import {
  CALLOUT_DIRECTIVE_RE,
  escape_directive_text,
  parse_callout_directive,
  type CalloutDirective,
} from "$lib/features/editor/domain/callout";
import { code_block_from_block } from "./inline_source_text";
import { schema } from "./schema";
import { compute_heading_ranges } from "./heading_fold_plugin";

type Dispatch = ((tr: Transaction) => void) | undefined;
type Command = (state: EditorState, dispatch?: Dispatch) => boolean;

export type BlockPlacement = "above" | "below";

export type TurnIntoTarget =
  | "paragraph"
  | "heading"
  | "blockquote"
  | "bullet_list"
  | "ordered_list"
  | "todo_list"
  | "code_block"
  | "callout"
  | "details_block";

function resolve_block_at_cursor(
  state: EditorState,
): { pos: number; node: ProseNode; end: number } | null {
  const $from = state.selection.$from;
  if ($from.depth < 1) return null;
  const pos = $from.start(1) - 1;
  const node = state.doc.nodeAt(pos);
  if (!node) return null;
  return { pos, node, end: pos + node.nodeSize };
}

function resolve_block_at_pos(
  state: EditorState,
  pos: number,
): { pos: number; node: ProseNode; end: number } | null {
  const node = state.doc.nodeAt(pos);
  if (!node) return null;
  return { pos, node, end: pos + node.nodeSize };
}

function is_list_node(node: ProseNode): boolean {
  const name = node.type.name;
  return name === "bullet_list" || name === "ordered_list";
}

function is_wrapped_block(node: ProseNode): boolean {
  return node.type.name === "blockquote" || is_list_node(node);
}

function is_container_block(node: ProseNode): boolean {
  const name = node.type.name;
  return (
    name === "callout" || name === "details_block" || is_wrapped_block(node)
  );
}

// A table cell, a callout title and a details summary hold inline content only.
function closed_container_depth($pos: ResolvedPos): number | null {
  const { parent, depth } = $pos;
  if (
    parent.type === schema.nodes.callout_title ||
    parent.type === schema.nodes.details_summary
  ) {
    return depth - 1;
  }
  for (let d = depth - 1; d > 0; d--) {
    if ($pos.node(d).type === schema.nodes.table) return d;
  }
  return null;
}

export function in_closed_container($pos: ResolvedPos): boolean {
  return closed_container_depth($pos) !== null;
}

export function insert_after_closed_container(
  tr: Transaction,
  pos: number,
  blocks: ProseNode | readonly ProseNode[],
): number | null {
  const $pos = tr.doc.resolve(pos);
  const depth = closed_container_depth($pos);
  if (depth === null) return null;
  const start = $pos.after(depth);
  tr.insert(start, blocks);
  return start;
}

function collect_inline_content(node: ProseNode): Fragment {
  if (node.isTextblock) return node.content;
  let content = Fragment.empty;
  node.forEach((child) => {
    const inner = collect_inline_content(child);
    content = content.append(inner);
  });
  return content;
}

function unwrap_to_textblocks(node: ProseNode): ProseNode[] {
  const blocks: ProseNode[] = [];
  node.forEach((child) => {
    if (child.isTextblock) {
      blocks.push(child);
    } else {
      blocks.push(...unwrap_to_textblocks(child));
    }
  });
  return blocks;
}

function replace_block_with(
  state: EditorState,
  dispatch: Dispatch,
  block: { pos: number; end: number },
  nodes: ProseNode[],
  cursor_offset = 1,
): boolean {
  if (!dispatch) return true;
  const tr = state.tr.replaceWith(block.pos, block.end, Fragment.from(nodes));
  const cursor = Math.min(block.pos + cursor_offset, tr.doc.content.size - 1);
  tr.setSelection(TextSelection.create(tr.doc, Math.max(cursor, 1)));
  dispatch(tr.scrollIntoView());
  return true;
}

export function create_turn_into_command(
  target: TurnIntoTarget,
  attrs?: Record<string, unknown>,
): Command {
  return (state: EditorState, dispatch?: Dispatch): boolean => {
    const block = resolve_block_at_cursor(state);
    if (!block) return false;

    const current_name = block.node.type.name;

    if (target === "paragraph") {
      if (current_name === "paragraph") return false;
      if (is_container_block(block.node)) {
        const paras = unwrap_to_textblocks(block.node).map((tb) =>
          schema.nodes.paragraph.create(null, tb.content),
        );
        if (paras.length === 0) paras.push(schema.nodes.paragraph.create());
        return replace_block_with(state, dispatch, block, paras);
      }
      return setBlockType(schema.nodes.paragraph)(state, dispatch);
    }

    if (target === "heading") {
      const level = (attrs?.level as number) ?? 1;
      if (current_name === "heading" && block.node.attrs["level"] === level) {
        return false;
      }
      if (is_container_block(block.node)) {
        const tbs = unwrap_to_textblocks(block.node);
        const first = tbs[0];
        const heading = schema.nodes.heading.create(
          { level, id: "" },
          first ? first.content : undefined,
        );
        const rest = tbs
          .slice(1)
          .map((tb) => schema.nodes.paragraph.create(null, tb.content));
        return replace_block_with(state, dispatch, block, [heading, ...rest]);
      }
      return setBlockType(schema.nodes.heading, { level })(state, dispatch);
    }

    if (target === "blockquote") {
      if (current_name === "blockquote") return false;
      if (is_list_node(block.node)) {
        const paras = unwrap_to_textblocks(block.node).map((tb) =>
          schema.nodes.paragraph.create(null, tb.content),
        );
        const bq = schema.nodes.blockquote.create(null, paras);
        return replace_block_with(state, dispatch, block, [bq], 2);
      }
      return wrapIn(schema.nodes.blockquote)(state, dispatch);
    }

    if (target === "bullet_list") {
      if (current_name === "bullet_list" && !has_checked_items(block.node))
        return false;
      if (is_container_block(block.node)) {
        const items = unwrap_to_textblocks(block.node).map((tb) =>
          schema.nodes.list_item.create(null, [
            schema.nodes.paragraph.create(null, tb.content),
          ]),
        );
        const list = schema.nodes.bullet_list.create(null, items);
        return replace_block_with(state, dispatch, block, [list], 3);
      }
      return wrapInList(schema.nodes.bullet_list)(state, dispatch);
    }

    if (target === "ordered_list") {
      if (current_name === "ordered_list") return false;
      if (is_container_block(block.node)) {
        const items = unwrap_to_textblocks(block.node).map((tb) =>
          schema.nodes.list_item.create(null, [
            schema.nodes.paragraph.create(null, tb.content),
          ]),
        );
        const list = schema.nodes.ordered_list.create(null, items);
        return replace_block_with(state, dispatch, block, [list], 3);
      }
      return wrapInList(schema.nodes.ordered_list)(state, dispatch);
    }

    if (target === "todo_list") {
      if (current_name === "bullet_list" && has_checked_items(block.node)) {
        return false;
      }
      if (is_container_block(block.node)) {
        const items = unwrap_to_textblocks(block.node).map((tb) =>
          schema.nodes.list_item.create(
            {
              checked: false,
              task_status: "todo",
              listType: "bullet",
              label: "•",
            },
            [schema.nodes.paragraph.create(null, tb.content)],
          ),
        );
        const list = schema.nodes.bullet_list.create(null, items);
        return replace_block_with(state, dispatch, block, [list], 3);
      }
      return wrap_as_todo(state, dispatch);
    }

    if (target === "code_block") {
      if (current_name === "code_block") return false;
      if (is_wrapped_block(block.node)) {
        return replace_block_with(state, dispatch, block, [
          code_block_from_block(block.node),
        ]);
      }
      return set_code_block(state, dispatch);
    }

    if (target === "callout") {
      if (current_name === "callout") return false;
      return convert_to_callout(state, dispatch, block);
    }

    if (target === "details_block") {
      if (current_name === "details_block") return false;
      return convert_to_details_block(state, dispatch, block);
    }

    return false;
  };
}

function has_checked_items(node: ProseNode): boolean {
  let found = false;
  node.forEach((child) => {
    if (child.attrs["checked"] != null) found = true;
  });
  return found;
}

// Select-all resolves at the top of the document, outside every list. A
// selected block with no text, such as a divider, has no text ends: the search
// then finds the text next to it.
function text_ends(selection: Selection): Selection {
  if (selection.$from.depth > 0) return selection;
  const text = TextSelection.between(selection.$from, selection.$to);
  const is_inside = text.from >= selection.from && text.to <= selection.to;
  return is_inside ? text : selection;
}

function selected_list_range(selection: Selection): NodeRange | null {
  const { $from, $to } = text_ends(selection);
  return $from.blockRange($to, is_list_node);
}

function set_selected_tasks(tr: Transaction, checked: false | null): void {
  const range = selected_list_range(tr.selection);
  if (!range) return;
  let pos = range.start;
  for (let i = range.startIndex; i < range.endIndex; i++) {
    const item = range.parent.child(i);
    if ((item.attrs["checked"] === null) !== (checked === null)) {
      tr.setNodeMarkup(pos, undefined, {
        ...item.attrs,
        checked,
        task_status: checked === null ? null : "todo",
      });
    }
    pos += item.nodeSize;
  }
}

function wrap_as_todo(state: EditorState, dispatch: Dispatch): boolean {
  return wrapInList(schema.nodes.bullet_list)(
    state,
    dispatch &&
      ((tr) => {
        set_selected_tasks(tr, false);
        dispatch(tr);
      }),
  );
}

export type ListKind = "bullet_list" | "ordered_list" | "task_list";

export function selected_list_kind(selection: Selection): ListKind | null {
  const range = selected_list_range(selection);
  if (!range) return null;
  if (range.parent.type === schema.nodes.ordered_list) return "ordered_list";
  const item = range.parent.child(range.startIndex);
  return item.attrs["checked"] === null ? "bullet_list" : "task_list";
}

function list_type_of(kind: ListKind): NodeType {
  return kind === "ordered_list"
    ? schema.nodes.ordered_list
    : schema.nodes.bullet_list;
}

function change_list_kind(
  kind: ListKind,
  state: EditorState,
  dispatch: Dispatch,
): boolean {
  const range = selected_list_range(state.selection);
  if (!range) return false;
  if (!dispatch) return true;
  const type = list_type_of(kind);
  const tr = state.tr;
  if (range.parent.type !== type) {
    tr.setNodeMarkup(range.$from.before(range.depth), type);
  }
  set_selected_tasks(tr, kind === "task_list" ? false : null);
  dispatch(tr.scrollIntoView());
  return true;
}

function selected_blocks({ $from, $to }: Selection) {
  const range = $from.blockRange($to);
  if (!range) return null;
  const blocks: ProseNode[] = [];
  for (let i = range.startIndex; i < range.endIndex; i++) {
    blocks.push(range.parent.child(i));
  }
  return { blocks, end: range.end };
}

// A list item starts with a paragraph, so a selected list cannot be wrapped:
// the paragraphs next to it join it as items.
function join_into_list(
  kind: ListKind,
  blocks: ProseNode[],
  end: number,
  state: EditorState,
  dispatch: Dispatch,
): boolean {
  const joinable = blocks.every(
    (block) => is_list_node(block) || block.type === schema.nodes.paragraph,
  );
  if (!joinable) return false;
  if (!dispatch) return true;

  const type = list_type_of(kind);
  const tr = state.tr;
  let block_end = end;
  for (const block of blocks.toReversed()) {
    const start = block_end - block.nodeSize;
    if (is_list_node(block)) {
      if (block.type !== type) tr.setNodeMarkup(start, type);
    } else {
      const range = tr.doc.resolve(start + 1).blockRange();
      if (!range) return false;
      tr.wrap(range, [{ type }, { type: schema.nodes.list_item }]);
    }
    const list_end = start + (tr.doc.nodeAt(start)?.nodeSize ?? 0);
    if (block_end < end) tr.join(list_end);
    block_end = start;
  }
  set_selected_tasks(tr, kind === "task_list" ? false : null);
  dispatch(tr.scrollIntoView());
  return true;
}

function with_text_selection(state: EditorState): EditorState {
  const selection = text_ends(state.selection);
  return selection === state.selection
    ? state
    : EditorState.create({ doc: state.doc, selection });
}

export function toggle_list(kind: ListKind): Command {
  return (view_state, dispatch) => {
    const state = with_text_selection(view_state);
    const current = selected_list_kind(state.selection);
    if (current === kind) {
      return liftListItem(schema.nodes.list_item)(state, dispatch);
    }
    if (current) return change_list_kind(kind, state, dispatch);
    const selected = selected_blocks(state.selection);
    if (selected?.blocks.some(is_list_node)) {
      const { blocks, end } = selected;
      return join_into_list(kind, blocks, end, state, dispatch);
    }
    if (kind === "task_list") return wrap_as_todo(state, dispatch);
    return wrapInList(schema.nodes[kind])(state, dispatch);
  };
}

export function toggle_blockquote(
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  const { $from, $to } = state.selection;
  const range = $from.blockRange(
    $to,
    (node) => node.type === schema.nodes.blockquote,
  );
  if (!range) return wrapIn(schema.nodes.blockquote)(state, dispatch);
  const target = liftTarget(range);
  if (target === null) return false;
  dispatch?.(state.tr.lift(range, target).scrollIntoView());
  return true;
}

function selected_textblocks(
  state: EditorState,
): { pos: number; node: ProseNode }[] {
  const blocks: { pos: number; node: ProseNode }[] = [];
  const { from, to } = state.selection;
  state.doc.nodesBetween(from, to, (node, pos) => {
    if (node.isTextblock) blocks.push({ pos, node });
    return !node.isTextblock;
  });
  return blocks;
}

function selection_in_code_block(
  { selection: { $from } }: EditorState,
  tr: Transaction,
): Selection {
  if ($from.depth === 0) {
    return Selection.near(tr.doc.resolve(tr.mapping.map($from.pos, -1)));
  }
  const start = tr.mapping.map($from.before(), -1);
  const size = tr.doc.nodeAt(start)?.content.size ?? 0;
  return TextSelection.create(
    tr.doc,
    start + 1 + Math.min($from.parentOffset, size),
  );
}

function set_code_block(state: EditorState, dispatch: Dispatch): boolean {
  if (!setBlockType(schema.nodes.code_block)(state)) return false;
  if (!dispatch) return true;
  const tr = state.tr;
  for (const { pos, node } of selected_textblocks(state)) {
    const $pos = state.doc.resolve(pos);
    const index = $pos.index();
    if (
      node.type === schema.nodes.code_block ||
      !$pos.parent.canReplaceWith(index, index + 1, schema.nodes.code_block)
    ) {
      continue;
    }
    const start = tr.mapping.map(pos, -1);
    tr.replaceWith(start, start + node.nodeSize, code_block_from_block(node));
  }
  tr.setSelection(selection_in_code_block(state, tr));
  dispatch(tr.scrollIntoView());
  return true;
}

function paragraphs_from_code(code: ProseNode): ProseNode[] {
  return code.textContent
    .split(/\n{2,}/)
    .map((text) =>
      schema.nodes.paragraph.create(null, text ? schema.text(text) : null),
    );
}

export function toggle_code_block(
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  const { $from } = state.selection;
  if ($from.parent.type !== schema.nodes.code_block) {
    return set_code_block(state, dispatch);
  }
  return replace_block_with(
    state,
    dispatch,
    { pos: $from.before(), end: $from.after() },
    paragraphs_from_code($from.parent),
  );
}

function line_end_after(line: Fragment, from: number): number {
  let end = line.size;
  line.forEach((node, offset) => {
    if (offset + node.nodeSize <= from || end < line.size) return;
    const start = Math.max(from - offset, 0);
    const index =
      node.type === schema.nodes.hardbreak
        ? 0
        : (node.text ?? "").indexOf("\n", start);
    if (index >= 0) end = offset + index;
  });
  return end;
}

function plain_text_before($pos: ResolvedPos): string | null {
  const first = $pos.parent.firstChild;
  if (!first?.isText || first.marks.length > 0) return null;
  return (first.text ?? "").slice(0, $pos.parentOffset);
}

function hidden_line_break($pos: ResolvedPos): boolean {
  return $pos.parent
    .textBetween(0, $pos.parentOffset, null, (leaf) =>
      leaf.type === schema.nodes.hardbreak ? "\n" : "",
    )
    .includes("\n");
}

function quote_marker_length($cursor: ResolvedPos): number | null {
  if (
    $cursor.parent.type !== schema.nodes.paragraph ||
    $cursor.node(-1).type !== schema.nodes.blockquote ||
    $cursor.index(-1) !== 0 ||
    hidden_line_break($cursor)
  ) {
    return null;
  }
  const text = plain_text_before($cursor);
  const match = text === null ? null : CALLOUT_DIRECTIVE_RE.exec(text);
  if (!text || !match) return null;
  return text.length - (match.groups?.["title"]?.length ?? 0);
}

function create_callout(
  data: CalloutDirective,
  title: Fragment,
  body: Fragment,
): ProseNode {
  return schema.nodes.callout.create(
    {
      callout_type: escape_directive_text(data.callout_type),
      callout_color: data.metadata && escape_directive_text(data.metadata),
      foldable: data.foldable,
      default_folded: data.default_folded,
      folded: data.default_folded,
    },
    [
      schema.nodes.callout_title.create(null, title),
      schema.nodes.callout_body.create(null, body),
    ],
  );
}

// `title_to` splits the first paragraph of the quote: the content before it is
// the title, the content after it starts the body. A title never goes past the
// first line, and the line break at the split belongs to neither side.
export function callout_from_quote(
  state: EditorState,
  title_to: "cursor" | "line_end",
): Transaction | null {
  const { $from, empty } = state.selection;
  if (!empty || $from.depth < 2) return null;
  const marker_length = quote_marker_length($from);
  if (marker_length === null) return null;

  const line = $from.parent.content;
  const data = parse_callout_directive(
    $from.parent.textBetween(0, marker_length),
  );
  if (!data) return null;

  const cursor = $from.parentOffset;
  const line_end = line_end_after(line, cursor);
  const title_end = title_to === "cursor" ? cursor : line_end;
  const body_start =
    title_end === line_end ? Math.min(line_end + 1, line.size) : title_end;
  const typed_title = line.cut(marker_length, title_end);
  const has_title = typed_title.textBetween(0, typed_title.size).trim() !== "";
  const title = has_title
    ? typed_title
    : Fragment.from(schema.text(data.title));

  const quote = $from.node(-1);
  const body = quote.content.cut(quote.child(0).nodeSize);
  const first_block = schema.nodes.paragraph.create(null, line.cut(body_start));
  const body_blocks =
    title_to === "cursor" || first_block.childCount > 0 || body.childCount === 0
      ? Fragment.from(first_block).append(body)
      : body;

  const start = $from.before(-1);
  const tr = state.tr.replaceWith(
    start,
    $from.after(-1),
    create_callout(data, title, body_blocks),
  );
  const title_start = start + 2;
  tr.setSelection(
    TextSelection.create(
      tr.doc,
      title_start,
      has_title ? title_start : title_start + title.size,
    ),
  );
  return closeHistory(tr).scrollIntoView();
}

function convert_to_details_block(
  state: EditorState,
  dispatch: Dispatch,
  block: { pos: number; node: ProseNode; end: number },
): boolean {
  if (!dispatch) return true;
  const inline = collect_inline_content(block.node);
  const summary = schema.nodes.details_summary.create(
    null,
    schema.text("Details"),
  );
  const body_para = schema.nodes.paragraph.create(null, inline);
  const content = schema.nodes.details_content.create(null, [body_para]);
  const details = schema.nodes.details_block.create({ open: true }, [
    summary,
    content,
  ]);
  const tr = state.tr.replaceWith(block.pos, block.end, details);
  tr.setSelection(TextSelection.create(tr.doc, block.pos + 2));
  dispatch(tr.scrollIntoView());
  return true;
}

function convert_to_callout(
  state: EditorState,
  dispatch: Dispatch,
  block: { pos: number; node: ProseNode; end: number },
): boolean {
  if (!dispatch) return true;
  const inline = collect_inline_content(block.node);
  const title = schema.nodes.callout_title.create(null);
  const body_para = schema.nodes.paragraph.create(null, inline);
  const body = schema.nodes.callout_body.create(null, [body_para]);
  const callout = schema.nodes.callout.create(
    { callout_type: "note", foldable: false, default_folded: false },
    [title, body],
  );
  const tr = state.tr.replaceWith(block.pos, block.end, callout);
  tr.setSelection(TextSelection.create(tr.doc, block.pos + 2));
  dispatch(tr.scrollIntoView());
  return true;
}

function unwrap_callout_nodes(callout: ProseNode): ProseNode[] {
  const title = callout.child(0);
  const body = callout.child(1);
  const body_is_single_empty_para =
    body.childCount === 1 &&
    body.child(0).type === schema.nodes.paragraph &&
    body.child(0).content.size === 0;

  if (title.content.size === 0 && body_is_single_empty_para) {
    return [schema.nodes.paragraph.create()];
  }

  const nodes: ProseNode[] = [
    schema.nodes.paragraph.create(null, title.content),
  ];
  for (let i = 0; i < body.childCount; i++) nodes.push(body.child(i));
  return nodes;
}

export function unwrap_callout_at(
  pos: number,
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  const node = state.doc.nodeAt(pos);
  if (!node || node.type !== schema.nodes.callout) return false;
  if (!dispatch) return true;

  const tr = state.tr.replaceWith(
    pos,
    pos + node.nodeSize,
    Fragment.from(unwrap_callout_nodes(node)),
  );
  tr.setSelection(TextSelection.create(tr.doc, pos + 1));
  dispatch(tr.scrollIntoView());
  return true;
}

export function unwrap_callout(
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  const $from = state.selection.$from;
  for (let d = $from.depth; d >= 0; d--) {
    if ($from.node(d).type === schema.nodes.callout) {
      return unwrap_callout_at($from.before(d), state, dispatch);
    }
  }
  return false;
}

function resolve_turn_into_block(
  state: EditorState,
  pos: number,
): { pos: number; node: ProseNode; end: number } | null {
  const block = resolve_block_at_pos(state, pos);
  if (!block || block.node.type.name !== "list_item") return block;
  const $pos = state.doc.resolve(pos);
  if ($pos.depth < 1) return block;
  return resolve_block_at_pos(state, $pos.start(1) - 1);
}

export function turn_into_at(
  target: TurnIntoTarget,
  attrs: Record<string, unknown> | undefined,
  pos: number,
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  const block = resolve_turn_into_block(state, pos);
  if (!block) return false;
  const replacement = build_turn_into_replacement(target, attrs, block);
  if (!replacement) return false;
  if (!dispatch) return true;

  const tr = state.tr.replaceWith(
    block.pos,
    block.end,
    Fragment.from(replacement),
  );
  select_near(tr, block.pos + 1, 1);
  dispatch(tr.scrollIntoView());
  return true;
}

export function duplicate_block(
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  const block = resolve_block_at_cursor(state);
  if (!block) return false;
  return duplicate_resolved_block(block, state, dispatch);
}

export function duplicate_block_at(
  pos: number,
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  const block = resolve_block_at_pos(state, pos);
  if (!block) return false;
  return duplicate_resolved_block(block, state, dispatch);
}

function duplicate_resolved_block(
  block: { pos: number; node: ProseNode; end: number },
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  if (!dispatch) return true;

  let insert_pos: number;
  let slice_start: number;
  let slice_end: number;

  if (block.node.type.name === "heading") {
    const ranges = compute_heading_ranges(state.doc);
    const range = ranges.find((r) => r.heading_pos === block.pos);
    if (range) {
      slice_start = range.heading_pos;
      slice_end = range.body_end;
      insert_pos = range.body_end;
    } else {
      slice_start = block.pos;
      slice_end = block.end;
      insert_pos = block.end;
    }
  } else {
    slice_start = block.pos;
    slice_end = block.end;
    insert_pos = block.end;
  }

  const content = state.doc.slice(slice_start, slice_end);
  const tr = state.tr.insert(insert_pos, content.content);
  tr.setSelection(TextSelection.create(tr.doc, insert_pos + 1));
  dispatch(tr.scrollIntoView());
  return true;
}

export function insert_block_at(
  pos: number,
  placement: BlockPlacement,
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  const block = resolve_block_at_pos(state, pos);
  if (!block) return false;
  if (!dispatch) return true;

  const insert_pos = placement === "above" ? block.pos : block.end;
  const tr = state.tr.insert(insert_pos, schema.nodes.paragraph.create());
  tr.setSelection(TextSelection.create(tr.doc, insert_pos + 1));
  dispatch(tr.scrollIntoView());
  return true;
}

export function delete_block(state: EditorState, dispatch?: Dispatch): boolean {
  const block = resolve_block_at_cursor(state);
  if (!block) return false;
  return delete_resolved_block(block, state, dispatch);
}

export function delete_block_at(
  pos: number,
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  const block = resolve_block_at_pos(state, pos);
  if (!block) return false;
  return delete_resolved_block(block, state, dispatch);
}

function select_near(tr: Transaction, pos: number, bias: 1 | -1 = -1): void {
  const clamped = Math.max(0, Math.min(pos, tr.doc.content.size));
  tr.setSelection(Selection.near(tr.doc.resolve(clamped), bias));
}

function delete_resolved_block(
  block: { pos: number; node: ProseNode; end: number },
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  if (!dispatch) return true;

  const is_only_child =
    state.doc.childCount === 1 && state.doc.resolve(block.pos).depth === 0;

  if (is_only_child) {
    const empty_para = schema.nodes.paragraph.create();
    const tr = state.tr.replaceWith(block.pos, block.end, empty_para);
    select_near(tr, block.pos + 1);
    dispatch(tr.scrollIntoView());
    return true;
  }

  const tr = state.tr.delete(block.pos, block.end);
  const anchor = block.node.type.name === "heading" ? block.pos : block.pos - 1;
  select_near(tr, anchor);
  dispatch(tr.scrollIntoView());
  return true;
}

export function batch_turn_into(
  target: TurnIntoTarget,
  attrs: Record<string, unknown> | undefined,
  positions: Set<number>,
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  if (positions.size === 0) return false;
  if (!dispatch) return true;
  const sorted = [...positions].sort((a, b) => b - a);
  let tr = state.tr;
  for (const pos of sorted) {
    const node = tr.doc.nodeAt(pos);
    if (!node) continue;
    const end = pos + node.nodeSize;
    const block = { pos, node, end };
    const replacement = build_turn_into_replacement(target, attrs, block);
    if (replacement) {
      tr = tr.replaceWith(pos, end, Fragment.from(replacement));
    }
  }
  tr.setSelection(
    TextSelection.create(
      tr.doc,
      Math.min(sorted[sorted.length - 1]! + 1, tr.doc.content.size - 1),
    ),
  );
  dispatch(tr.scrollIntoView());
  return true;
}

export function batch_duplicate(
  positions: Set<number>,
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  if (positions.size === 0) return false;
  if (!dispatch) return true;
  const sorted = [...positions].sort((a, b) => b - a);
  const tr = state.tr;
  for (const pos of sorted) {
    const node = tr.doc.nodeAt(pos);
    if (!node) continue;
    const end = pos + node.nodeSize;
    if (node.type.name === "heading") {
      const ranges = compute_heading_ranges(tr.doc);
      const range = ranges.find((r) => r.heading_pos === pos);
      if (range) {
        const content = tr.doc.slice(range.heading_pos, range.body_end);
        tr.insert(range.body_end, content.content);
        continue;
      }
    }
    const content = tr.doc.slice(pos, end);
    tr.insert(end, content.content);
  }
  dispatch(tr.scrollIntoView());
  return true;
}

export function batch_delete(
  positions: Set<number>,
  state: EditorState,
  dispatch?: Dispatch,
): boolean {
  if (positions.size === 0) return false;
  if (!dispatch) return true;
  const sorted = [...positions].sort((a, b) => b - a);
  const tr = state.tr;
  for (const pos of sorted) {
    const node = tr.doc.nodeAt(pos);
    if (!node) continue;
    if (tr.doc.childCount <= 1) {
      const empty_para = schema.nodes.paragraph.create();
      tr.replaceWith(pos, pos + node.nodeSize, empty_para);
      break;
    }
    tr.delete(pos, pos + node.nodeSize);
  }
  select_near(tr, 1);
  dispatch(tr.scrollIntoView());
  return true;
}

function build_turn_into_replacement(
  target: TurnIntoTarget,
  attrs: Record<string, unknown> | undefined,
  block: { pos: number; node: ProseNode; end: number },
): ProseNode[] | null {
  const node = block.node;
  const current_name = node.type.name;

  if (target === "paragraph") {
    if (current_name === "paragraph") return null;
    if (is_container_block(node)) {
      const paras = unwrap_to_textblocks(node).map((tb) =>
        schema.nodes.paragraph.create(null, tb.content),
      );
      return paras.length > 0 ? paras : [schema.nodes.paragraph.create()];
    }
    return [schema.nodes.paragraph.create(null, collect_inline_content(node))];
  }

  if (target === "heading") {
    const level = (attrs?.level as number) ?? 1;
    if (current_name === "heading" && node.attrs["level"] === level)
      return null;
    if (is_container_block(node)) {
      const tbs = unwrap_to_textblocks(node);
      const first = tbs[0];
      const heading = schema.nodes.heading.create(
        { level, id: "" },
        first ? first.content : undefined,
      );
      const rest = tbs
        .slice(1)
        .map((tb) => schema.nodes.paragraph.create(null, tb.content));
      return [heading, ...rest];
    }
    return [
      schema.nodes.heading.create(
        { level, id: "" },
        collect_inline_content(node),
      ),
    ];
  }

  if (target === "blockquote") {
    if (current_name === "blockquote") return null;
    if (is_list_node(node)) {
      const paras = unwrap_to_textblocks(node).map((tb) =>
        schema.nodes.paragraph.create(null, tb.content),
      );
      return [schema.nodes.blockquote.create(null, paras)];
    }
    const para = node.isTextblock
      ? schema.nodes.paragraph.create(null, node.content)
      : schema.nodes.paragraph.create(null, collect_inline_content(node));
    return [schema.nodes.blockquote.create(null, [para])];
  }

  if (target === "bullet_list" || target === "ordered_list") {
    const list_type =
      target === "bullet_list"
        ? schema.nodes.bullet_list
        : schema.nodes.ordered_list;
    if (
      current_name === target &&
      !(target === "bullet_list" && has_checked_items(node))
    )
      return null;
    if (is_container_block(node)) {
      const items = unwrap_to_textblocks(node).map((tb) =>
        schema.nodes.list_item.create(null, [
          schema.nodes.paragraph.create(null, tb.content),
        ]),
      );
      return [list_type.create(null, items)];
    }
    const item = schema.nodes.list_item.create(null, [
      schema.nodes.paragraph.create(null, collect_inline_content(node)),
    ]);
    return [list_type.create(null, [item])];
  }

  if (target === "todo_list") {
    if (current_name === "bullet_list" && has_checked_items(node)) return null;
    const tbs = is_container_block(node) ? unwrap_to_textblocks(node) : [node];
    const items = tbs.map((tb) =>
      schema.nodes.list_item.create(
        {
          checked: false,
          task_status: "todo",
          listType: "bullet",
          label: "•",
        },
        [
          schema.nodes.paragraph.create(
            null,
            tb.isTextblock ? tb.content : collect_inline_content(tb),
          ),
        ],
      ),
    );
    return [schema.nodes.bullet_list.create(null, items)];
  }

  if (target === "code_block") {
    if (current_name === "code_block") return null;
    return [code_block_from_block(node)];
  }

  if (target === "callout") {
    if (current_name === "callout") return null;
    const inline = collect_inline_content(node);
    const title = schema.nodes.callout_title.create(null);
    const body_para = schema.nodes.paragraph.create(null, inline);
    const body = schema.nodes.callout_body.create(null, [body_para]);
    return [
      schema.nodes.callout.create(
        { callout_type: "note", foldable: false, default_folded: false },
        [title, body],
      ),
    ];
  }

  if (target === "details_block") {
    if (current_name === "details_block") return null;
    const inline = collect_inline_content(node);
    const summary = schema.nodes.details_summary.create(
      null,
      schema.text("Details"),
    );
    const body_para = schema.nodes.paragraph.create(null, inline);
    const content = schema.nodes.details_content.create(null, [body_para]);
    return [
      schema.nodes.details_block.create({ open: true }, [summary, content]),
    ];
  }

  return null;
}
