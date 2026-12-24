import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { MarkType, Node as ProseNode } from "prosemirror-model";
import { inline_text } from "./inline_text";
import { CLOSING_DELIMITER_TYPED_META } from "./paired_delimiter_plugin";

const MARKDOWN_LINK_REGEX =
  /\[([^\]\ufffc]+)\]\(([^)\n\ufffc]+?\.md|[^)\s\ufffc]+)\)/gi;
const ZERO_WIDTH_SPACE = "\u200B";

function is_convertible(
  text_block: ProseNode,
  from: number,
  text_length: number,
  to: number,
  link_type: MarkType,
): boolean {
  const text_start = from + 1;
  const text_end = text_start + text_length;
  let result = true;
  text_block.nodesBetween(from, to, (node, pos) => {
    const is_in_link_text =
      pos >= text_start && pos + node.nodeSize <= text_end;
    const has_code_syntax =
      !is_in_link_text &&
      node.marks.some(({ type }) => type.name === "code_inline");
    const is_source = node.marks.some(({ type }) => type.name === "md_source");
    if (
      !node.isText ||
      link_type.isInSet(node.marks) ||
      has_code_syntax ||
      is_source
    )
      result = false;
    return false;
  });
  return result;
}

type TypedLink = {
  full_match: string;
  link_text: string;
  normalized_href: string;
  match_start_index: number;
};

function find_typed_link(
  text_block: ProseNode,
  combined: string,
  window_start: number,
  anchor: number,
  link_type: MarkType,
): TypedLink | null {
  const window_text = combined.slice(window_start, anchor);
  for (const match of window_text.matchAll(MARKDOWN_LINK_REGEX)) {
    const [full_match, link_text, href] = match;
    const normalized_href = href?.trim();
    if (!link_text || !normalized_href) continue;

    const match_start_index = window_start + match.index;
    if (combined[match_start_index - 1] === "!") continue;

    const match_end_index = match_start_index + full_match.length;
    if (
      !is_convertible(
        text_block,
        match_start_index,
        link_text.length,
        match_end_index,
        link_type,
      )
    )
      continue;

    return { full_match, link_text, normalized_href, match_start_index };
  }
  return null;
}

export function create_markdown_link_input_rule_prose_plugin(input: {
  link_type: MarkType;
}) {
  return new Plugin({
    key: new PluginKey("markdown-link-converter"),
    appendTransaction(transactions, _oldState, newState) {
      if (
        !transactions.some(
          (tr) => tr.docChanged || tr.getMeta(CLOSING_DELIMITER_TYPED_META),
        )
      )
        return null;

      const from = newState.selection.$from;
      const text_block = from.parent;
      if (!text_block.isTextblock) return null;
      if (text_block.type.name === "code_block") return null;

      const combined = inline_text(text_block);
      if (combined === "") return null;

      const window_before = 256;
      const anchor = from.parentOffset;
      const window_start = Math.max(0, anchor - window_before);

      const typed_link = find_typed_link(
        text_block,
        combined,
        window_start,
        anchor,
        input.link_type,
      );
      if (!typed_link) return null;
      const { full_match, link_text, normalized_href, match_start_index } =
        typed_link;

      const start = from.start() + match_start_index;

      const text_start = start + 1;
      const text_end = text_start + link_text.length;
      const link = input.link_type.create({
        href: normalized_href,
        link_source: "markdown",
      });
      const outer_marks = newState.doc.nodeAt(start)?.marks;
      const tr = newState.tr
        .replaceWith(
          text_end,
          start + full_match.length,
          newState.schema.text(ZERO_WIDTH_SPACE, outer_marks),
        )
        .addMark(text_start, text_end, link)
        .delete(start, text_start);
      tr.setSelection(
        TextSelection.create(tr.doc, start + link_text.length + 1),
      );

      return tr;
    },
  });
}
