import { Plugin, PluginKey, TextSelection } from "prosemirror-state";
import type { MarkType, Node as ProseNode } from "prosemirror-model";
import { inline_text } from "./inline_text";
import { CLOSING_DELIMITER_TYPED_META } from "./paired_delimiter_plugin";

const MARKDOWN_LINK_REGEX =
  /\[([^\]\ufffc]+)\]\(([^)\n\ufffc]+?\.md|[^)\s\ufffc]+)\)/i;
const ZERO_WIDTH_SPACE = "\u200B";

function is_unlinked_text(
  text_block: ProseNode,
  from: number,
  to: number,
  link_type: MarkType,
): boolean {
  let result = true;
  text_block.nodesBetween(from, to, (node) => {
    if (!node.isText || link_type.isInSet(node.marks)) result = false;
    return false;
  });
  return result;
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
      const window_after = 64;
      const anchor = from.parentOffset;
      const window_start = Math.max(0, anchor - window_before);
      const window_end = Math.min(combined.length, anchor + window_after);
      const window_text = combined.slice(window_start, window_end);

      const match = MARKDOWN_LINK_REGEX.exec(window_text);
      if (!match) return null;

      const [full_match, link_text, href] = match;
      if (!link_text || !href) return null;
      const normalized_href = href.trim();
      if (normalized_href === "") return null;

      const match_start_index = window_start + match.index;
      if (match_start_index > 0 && combined[match_start_index - 1] === "!")
        return null;

      const match_end_index = match_start_index + full_match.length;
      if (anchor < match_end_index) return null;
      if (
        !is_unlinked_text(
          text_block,
          match_start_index,
          match_end_index,
          input.link_type,
        )
      )
        return null;

      const start = from.start() + match_start_index;

      const tr = newState.tr;
      tr.replaceWith(start, start + full_match.length, [
        newState.schema.text(link_text, [
          input.link_type.create({
            href: normalized_href,
            link_source: "markdown",
          }),
        ]),
        newState.schema.text(ZERO_WIDTH_SPACE),
      ]);
      tr.setSelection(
        TextSelection.create(tr.doc, start + link_text.length + 1),
      );
      tr.setStoredMarks([]);

      return tr;
    },
  });
}
