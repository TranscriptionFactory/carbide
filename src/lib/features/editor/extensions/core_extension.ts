import {
  TextSelection,
  Plugin,
  type Command,
  type EditorState,
  type Transaction,
} from "prosemirror-state";
import type { NodeType } from "prosemirror-model";
import { history, undo, redo } from "prosemirror-history";
import { keymap } from "prosemirror-keymap";
import { baseKeymap, chainCommands, toggleMark } from "prosemirror-commands";
import {
  splitListItem,
  liftListItem,
  sinkListItem,
} from "prosemirror-schema-list";
import { undoInputRule } from "prosemirror-inputrules";
import { dropCursor } from "prosemirror-dropcursor";
import { gapCursor } from "prosemirror-gapcursor";
import { schema } from "../adapters/markdown_pipeline";
import { create_trailing_paragraph_plugin } from "../adapters/trailing_paragraph_plugin";
import { create_dirty_state_prose_plugin } from "../adapters/dirty_state_plugin";
import { create_editor_context_plugin_instance } from "../adapters/editor_context_plugin";
import { create_emoji_prose_plugin } from "../adapters/emoji_plugin";
import { create_frontmatter_guard_plugin } from "../adapters/frontmatter_guard_plugin";
import { create_typography_prose_plugin } from "../adapters/typography_plugin";
import { create_outline_prose_plugin } from "../adapters/outline_plugin";
import { create_block_input_rules_prose_plugin } from "../adapters/block_input_rules_plugin";
import {
  create_turn_into_command,
  duplicate_block,
} from "../adapters/block_transforms";
import type { EditorExtension, PluginContext } from "./types";

function extend_selection_down(
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const { doc, selection } = state;
  const anchor = selection.$anchor.pos;
  const head = selection.$head.pos;
  const $head = doc.resolve(head);

  let target = doc.content.size;
  for (let depth = $head.depth; depth >= 1; depth--) {
    const parent = $head.node(depth);
    if (parent.type.spec.isolating && parent.type.spec.atom) {
      return false;
    }
    const end_of_parent = $head.end(depth);
    if (head < end_of_parent) {
      target = end_of_parent;
      break;
    }
    target = $head.after(depth);
    const next_node = doc.nodeAt(target);
    if (next_node) {
      target = target + next_node.nodeSize;
      break;
    }
  }

  if (target === head) return false;
  if (!dispatch) return true;

  const clamped = Math.min(target, doc.content.size);
  const tr = state.tr.setSelection(TextSelection.create(doc, anchor, clamped));
  dispatch(tr.scrollIntoView());
  return true;
}

function extend_selection_up(
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
): boolean {
  const { doc, selection } = state;
  const anchor = selection.$anchor.pos;
  const head = selection.$head.pos;
  const $head = doc.resolve(head);

  let target = 0;
  for (let depth = $head.depth; depth >= 1; depth--) {
    const parent = $head.node(depth);
    if (parent.type.spec.isolating && parent.type.spec.atom) {
      return false;
    }
    const start_of_parent = $head.start(depth);
    if (head > start_of_parent) {
      target = start_of_parent;
      break;
    }
    target = $head.before(depth);
    const before = target - 1;
    if (before >= 0) {
      const $before = doc.resolve(before);
      target = $before.start($before.depth);
      break;
    }
  }

  if (target === head) return false;
  if (!dispatch) return true;

  const clamped = Math.max(target, 0);
  const tr = state.tr.setSelection(TextSelection.create(doc, anchor, clamped));
  dispatch(tr.scrollIntoView());
  return true;
}

export function selection_in_table(state: EditorState): boolean {
  const $head = state.selection.$head;
  for (let depth = $head.depth; depth >= 1; depth--) {
    if ($head.node(depth).type.spec["tableRole"] != null) return true;
  }
  return false;
}

function reset_task_at_selection(tr: Transaction): Transaction {
  const { $from } = tr.selection;
  const { attrs } = $from.node(-1);
  if (attrs["checked"] === null && attrs["task_status"] === null) return tr;
  return tr.setNodeMarkup($from.before(-1), undefined, {
    ...attrs,
    checked: false,
    task_status: "todo",
  });
}

function split_list_item(item_type: NodeType): Command {
  const split = splitListItem(item_type);
  return (state, dispatch) =>
    split(
      state,
      dispatch &&
        ((tr) => {
          dispatch(reset_task_at_selection(tr));
        }),
    );
}

export function create_core_extension(ctx: PluginContext): EditorExtension {
  const plugins: Plugin[] = [];

  const strikethrough_mark_type = schema.marks.strikethrough;
  const strong_mark_type = schema.marks.strong;
  const em_mark_type = schema.marks.em;
  const code_inline_mark_type = schema.marks.code_inline;
  const highlight_mark_type = schema.marks.highlight;

  plugins.push(
    keymap({
      "Mod-z": undo,
      "Mod-y": redo,
      "Mod-Shift-z": redo,
      ...(strong_mark_type ? { "Mod-b": toggleMark(strong_mark_type) } : {}),
      ...(em_mark_type ? { "Mod-i": toggleMark(em_mark_type) } : {}),
      ...(code_inline_mark_type
        ? { "Mod-e": toggleMark(code_inline_mark_type) }
        : {}),
      "Mod-Shift-e": (pm_state, dispatch) => {
        const { $from, $to } = pm_state.selection;
        const code_block_type = schema.nodes.code_block;

        if ($from.parent.type.name === "code_block") {
          if (!dispatch) return true;
          const pos = $from.before($from.depth);
          const node = pm_state.doc.nodeAt(pos);
          if (!node) return false;
          const text = node.textContent;
          const lines = text.split("\n");
          const paragraphs = lines.map((line) =>
            schema.nodes.paragraph.create(
              null,
              line ? schema.text(line) : undefined,
            ),
          );
          const tr = pm_state.tr.replaceWith(
            pos,
            pos + node.nodeSize,
            paragraphs,
          );
          dispatch(tr.scrollIntoView());
          return true;
        }

        if (!dispatch) return true;
        const range_start = $from.before($from.depth);
        const range_end = $to.after($to.depth);
        const text = pm_state.doc.textBetween(
          range_start,
          range_end,
          "\n",
          "\n",
        );
        const code_block = code_block_type.create(
          { language: "" },
          text ? schema.text(text) : undefined,
        );
        const tr = pm_state.tr.replaceWith(range_start, range_end, code_block);
        tr.setSelection(
          TextSelection.create(
            tr.doc,
            range_start + 1,
            range_start + 1 + text.length,
          ),
        );
        dispatch(tr.scrollIntoView());
        return true;
      },
      ...(strikethrough_mark_type
        ? { "Mod-Shift-x": toggleMark(strikethrough_mark_type) }
        : {}),
      ...(highlight_mark_type
        ? { "Mod-Alt-h": toggleMark(highlight_mark_type) }
        : {}),
    }),
  );

  plugins.push(
    keymap({
      "Mod-Shift-0": create_turn_into_command("paragraph"),
      "Mod-Shift-1": create_turn_into_command("heading", { level: 1 }),
      "Mod-Shift-2": create_turn_into_command("heading", { level: 2 }),
      "Mod-Shift-3": create_turn_into_command("heading", { level: 3 }),
      "Mod-Shift-d": duplicate_block,
    }),
  );

  plugins.push(
    keymap({
      "Mod-Shift-ArrowDown": extend_selection_down,
      "Mod-Shift-ArrowUp": extend_selection_up,
    }),
  );

  const list_item_type = schema.nodes["list_item"];
  if (list_item_type) {
    plugins.push(
      keymap({
        Enter: chainCommands(
          split_list_item(list_item_type),
          liftListItem(list_item_type),
        ),
        Tab: chainCommands(
          sinkListItem(list_item_type),
          (state) => !selection_in_table(state),
        ),
        "Shift-Tab": chainCommands(
          liftListItem(list_item_type),
          (state) => !selection_in_table(state),
        ),
      }),
    );
  }

  plugins.push(keymap({ Backspace: undoInputRule }));
  plugins.push(keymap(baseKeymap));
  plugins.push(history());
  plugins.push(dropCursor());
  plugins.push(gapCursor());
  plugins.push(create_trailing_paragraph_plugin());
  plugins.push(create_emoji_prose_plugin());
  plugins.push(create_typography_prose_plugin());
  plugins.push(create_block_input_rules_prose_plugin());
  plugins.push(
    create_editor_context_plugin_instance({
      note_path: ctx.get_note_path(),
    }),
  );
  plugins.push(create_outline_prose_plugin());
  plugins.push(
    create_dirty_state_prose_plugin({
      on_dirty_state_change: () => {},
    }),
  );
  plugins.push(create_frontmatter_guard_plugin());

  return { plugins };
}

export { editor_context_plugin_key } from "../adapters/editor_context_plugin";
export { outline_plugin_key } from "../adapters/outline_plugin";
export { dirty_state_plugin_key } from "../adapters/dirty_state_plugin";
