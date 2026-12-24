import { InputRule, inputRules } from "prosemirror-inputrules";
import { Fragment } from "prosemirror-model";
import type { MarkType, Node as ProseNode } from "prosemirror-model";
import type { Plugin, Transaction } from "prosemirror-state";
import { TextSelection } from "prosemirror-state";
import { inline_source_text } from "./inline_source_text";
import { inline_text } from "./inline_text";
import { schema } from "./schema";

function without_bare_url_links(content: Fragment): Fragment {
  const nodes: ProseNode[] = [];
  content.forEach((node) => {
    const marks = node.marks.filter(
      ({ type, attrs }) =>
        type !== schema.marks.link || attrs["href"] !== node.text,
    );
    nodes.push(node.mark(marks));
  });
  return Fragment.from(nodes);
}

// Code holds text only. A link, an image or emphasis that was typed before the
// closing backtick becomes its Markdown again.
function replace_with_code(tr: Transaction, from: number, to: number): number {
  const content = without_bare_url_links(tr.doc.slice(from, to).content);
  const source = inline_source_text(content);
  const outer_marks = tr.doc.resolve(from).marks();
  const code = schema.marks.code_inline.create();
  tr.replaceWith(from, to, schema.text(source, code.addToSet(outer_marks)));
  return from + source.length;
}

// The pattern runs again on text with one character for each position: the text
// of the input rule has no fixed relation to positions when the line holds
// inline nodes.
export function create_mark_input_rule(
  pattern: RegExp,
  delimiter: string,
  mark_type: MarkType,
): InputRule {
  return new InputRule(pattern, (state, [typed_match], start, end) => {
    const $end = state.doc.resolve(end);
    const pending = typed_match.slice(end - start);
    const line = inline_text($end.parent, $end.parentOffset) + pending;
    const match = pattern.exec(line);
    const content = match?.[1];
    if (!match || !content) return null;

    const prefix = match[0].startsWith(delimiter) ? 0 : 1;
    const open = $end.start() + match.index + prefix;
    const from = open + delimiter.length;
    const to = from + content.length;

    const tr = state.tr.delete(to, end);
    let content_end = to;
    if (mark_type === schema.marks.code_inline) {
      content_end = replace_with_code(tr, from, to);
    } else {
      tr.addMark(from, to, mark_type.create());
    }
    const caret = content_end - delimiter.length;
    tr.delete(open, from);
    return tr
      .setSelection(TextSelection.create(tr.doc, caret))
      .removeStoredMark(mark_type);
  });
}

export function create_inline_mark_input_rules_prose_plugin(): Plugin {
  const { strong, em, code_inline, highlight } = schema.marks;
  return inputRules({
    rules: [
      create_mark_input_rule(/(?:^|[^*])\*\*([^*]+)\*\*$/, "**", strong),
      create_mark_input_rule(/(?:^|[^*])\*([^*]+)\*$/, "*", em),
      create_mark_input_rule(/(?:^|[^`])`([^`]+)`$/, "`", code_inline),
      create_mark_input_rule(/(?:^|[^=])==([^=]+)==$/, "==", highlight),
    ],
  });
}
