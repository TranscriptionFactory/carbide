import {
  InputRule,
  inputRules,
  textblockTypeInputRule,
  wrappingInputRule,
} from "prosemirror-inputrules";
import { TextSelection, type Plugin } from "prosemirror-state";
import {
  callout_from_quote,
  in_closed_container,
  insert_after_closed_container,
} from "./block_transforms";
import { schema } from "./schema";

const heading_rule = textblockTypeInputRule(
  /^(#{1,6})\s$/,
  schema.nodes.heading,
  (match) => ({ level: match[1]?.length ?? 1 }),
);

const bullet_list_rule = wrappingInputRule(
  /^\s*([-*])\s$/,
  schema.nodes.bullet_list,
);

const ordered_list_rule = wrappingInputRule(
  /^(\d+)\.\s$/,
  schema.nodes.ordered_list,
  (match) => ({ order: Number(match[1]) }),
);

const blockquote_rule = wrappingInputRule(/^>\s$/, schema.nodes.blockquote);

const hr_rule = new InputRule(/^---$/, (state, _match, start, end) => {
  const $start = state.doc.resolve(start);
  if (!$start.parent.isTextblock || end !== $start.end()) return null;

  const hr_node = schema.nodes.hr.create();
  const para_node = schema.nodes.paragraph.create();

  if (in_closed_container($start)) {
    const tr = state.tr.delete(start, end);
    const hr_pos = insert_after_closed_container(tr, start, [
      hr_node,
      para_node,
    ]);
    if (hr_pos === null) return null;
    return tr.setSelection(TextSelection.create(tr.doc, hr_pos + 2));
  }

  const block_start = $start.before();
  const block_end = $start.after();

  return state.tr.replaceWith(block_start, block_end, [hr_node, para_node]);
});

function task_attrs(mark: string | undefined) {
  const checked = mark !== " ";
  return { checked, task_status: checked ? "done" : "todo" };
}

const task_list_rule = new InputRule(
  /^\s*-\s\[([ xX])\]\s$/,
  (state, match, _start, end) => {
    const $end = state.doc.resolve(end);
    if (!$end.parent.isTextblock || in_closed_container($end)) return null;

    const rest = $end.parent.content.cut($end.parentOffset);
    const para = schema.nodes.paragraph.create(null, rest);
    const item = schema.nodes.list_item.create(task_attrs(match[1]), para);
    const list = schema.nodes.bullet_list.create(null, item);
    const block_start = $end.before();
    const tr = state.tr.replaceWith(block_start, $end.after(), list);

    return tr.setSelection(TextSelection.near(tr.doc.resolve(block_start + 1)));
  },
);

// `- ` becomes a list item before the brackets are typed, so the marker that
// follows is matched inside the item.
const task_item_rule = new InputRule(
  /^\s*\[([ xX])\]\s$/,
  (state, match, start, end) => {
    const $start = state.doc.resolve(start);
    const item = $start.node(-1);
    if (item?.type !== schema.nodes.list_item || $start.index(-1) !== 0) {
      return null;
    }
    if (item.attrs["checked"] !== null || item.attrs["task_status"] !== null) {
      return null;
    }

    return state.tr
      .delete(start, end)
      .setNodeMarkup($start.before(-1), undefined, {
        ...item.attrs,
        ...task_attrs(match[1]),
      });
  },
);

const callout_rule = new InputRule(
  /^\[![^\]|]+(?:\|[^\]]*)?\][+-]?\s$/,
  (state) => callout_from_quote(state, "line_end"),
);

export function create_block_input_rules_prose_plugin(): Plugin {
  return inputRules({
    rules: [
      heading_rule,
      bullet_list_rule,
      ordered_list_rule,
      blockquote_rule,
      hr_rule,
      task_list_rule,
      task_item_rule,
      callout_rule,
    ],
  });
}
