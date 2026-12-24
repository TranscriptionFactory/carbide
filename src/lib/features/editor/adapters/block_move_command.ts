import { closeHistory } from "prosemirror-history";
import type { Node as ProseNode, NodeRange } from "prosemirror-model";
import type { Command, EditorState, Selection } from "prosemirror-state";
import {
  compute_heading_ranges,
  heading_fold_plugin_key,
  type HeadingRange,
} from "./heading_fold_plugin";
import { schema } from "./schema";

type Direction = "up" | "down";
type Span = { from: number; to: number };

// The items of the innermost list that holds the selection, or the top-level
// blocks: the same units that the drag handle moves.
function selected_range({ $from, $to }: Selection): NodeRange | null {
  const { doc, bullet_list, ordered_list } = schema.nodes;
  return $from.blockRange($to, ({ type }) =>
    [doc, bullet_list, ordered_list].includes(type),
  );
}

function section_at(ranges: HeadingRange[], pos: number): Span | null {
  const range = ranges.find(({ heading_pos }) => heading_pos === pos);
  return range ? { from: pos, to: range.body_end } : null;
}

function selected_heading_level({
  parent,
  startIndex,
  endIndex,
}: NodeRange): number | null {
  const levels: number[] = [];
  for (let i = startIndex; i < endIndex; i++) {
    const { type, attrs } = parent.child(i);
    if (type === schema.nodes.heading) levels.push(attrs["level"] as number);
  }
  return levels.length > 0 ? Math.min(...levels) : null;
}

function section_end(doc: ProseNode, range: NodeRange, level: number): number {
  let end = doc.content.size;
  doc.forEach((node, pos) => {
    const closes =
      node.type === schema.nodes.heading &&
      (node.attrs["level"] as number) <= level;
    if (closes && pos >= range.end) end = Math.min(end, pos);
  });
  return end;
}

// A section changes places only with a section of its own level, so that no
// text goes below a different heading.
function neighbor_section(
  doc: ProseNode,
  moved: Span,
  level: number,
  direction: Direction,
): Span | null {
  const headings: { pos: number; level: number }[] = [];
  doc.forEach(({ type, attrs }, pos) => {
    if (type === schema.nodes.heading && attrs["level"] <= level) {
      headings.push({ pos, level: attrs["level"] as number });
    }
  });
  if (direction === "up") {
    const previous = headings.findLast(({ pos }) => pos < moved.from);
    return previous?.level === level
      ? { from: previous.pos, to: moved.from }
      : null;
  }
  const index = headings.findIndex(({ pos }) => pos === moved.to);
  if (headings[index]?.level !== level) return null;
  return {
    from: moved.to,
    to: headings[index + 1]?.pos ?? doc.content.size,
  };
}

function neighbor_block(
  state: EditorState,
  range: NodeRange,
  direction: Direction,
): Span | null {
  const { parent, start, end, startIndex, endIndex } = range;
  const block = parent.maybeChild(
    direction === "up" ? startIndex - 1 : endIndex,
  );
  if (!block || block.type === schema.nodes.frontmatter) return null;
  const span =
    direction === "up"
      ? { from: start - block.nodeSize, to: start }
      : { from: end, to: end + block.nodeSize };
  if (parent !== state.doc) return span;

  const folded = heading_fold_plugin_key.getState(state)?.folded;
  if (!folded?.size) return span;
  const sections = compute_heading_ranges(state.doc);
  const folded_sections = [...folded]
    .toSorted((a, b) => a - b)
    .map((pos) => section_at(sections, pos));
  return (
    folded_sections.find(
      (section) =>
        section && section.from <= span.from && section.to >= span.to,
    ) ?? span
  );
}

// The neighbor changes places, not the selected blocks: they keep the cursor,
// the selection and their fold state.
export function move_blocks(direction: Direction): Command {
  return (state, dispatch) => {
    const range = selected_range(state.selection);
    if (!range) return false;
    const { doc } = state;
    const level = range.depth === 0 ? selected_heading_level(range) : null;
    const moved = {
      from: range.start,
      to: level === null ? range.end : section_end(doc, range, level),
    };
    const neighbor =
      level === null
        ? neighbor_block(state, range, direction)
        : neighbor_section(doc, moved, level, direction);
    if (!neighbor || doc.nodeAt(moved.from)?.type === schema.nodes.frontmatter)
      return true;

    const { content } = doc.slice(neighbor.from, neighbor.to);
    const tr = state.tr;
    if (direction === "up") {
      tr.insert(moved.to, content).delete(neighbor.from, neighbor.to);
    } else {
      tr.delete(neighbor.from, neighbor.to).insert(moved.from, content);
    }
    dispatch?.(closeHistory(tr).scrollIntoView());
    return true;
  };
}
