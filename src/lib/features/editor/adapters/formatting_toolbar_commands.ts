import type { EditorView } from "prosemirror-view";
import { toggleMark, setBlockType } from "prosemirror-commands";
import { undo, redo } from "prosemirror-history";
import type { EditorState } from "prosemirror-state";
import type { Transaction } from "prosemirror-state";
import type { Mark, MarkType, Node, NodeType } from "prosemirror-model";
import type { PastedImagePayload } from "$lib/shared/types/editor";
import {
  build_source_transition,
  normalize_source_in_place,
} from "./source_in_place_plugin";
import {
  insert_after_closed_container,
  selected_list_kind,
  toggle_blockquote,
  toggle_code_block,
  toggle_list,
} from "./block_transforms";
import { schema } from "./markdown_pipeline";

export type FormattingCommand =
  | "undo"
  | "redo"
  | "bold"
  | "italic"
  | "strikethrough"
  | "code"
  | "highlight"
  | "link"
  | "heading1"
  | "heading2"
  | "heading3"
  | "blockquote"
  | "bullet_list"
  | "ordered_list"
  | "task_list"
  | "code_block"
  | "table"
  | "horizontal_rule"
  | "image";

export function get_active_marks(view: EditorView): Set<string> {
  // Revealed source has no formatting marks: read them where a command does.
  const formatted = build_source_transition(view.state, true) ?? view.state;
  const marks = formatted.selection.$from.marks();
  const active = new Set<string>();
  for (const mark of marks) {
    active.add(mark.type.name);
  }
  return active;
}

function get_mark_type(name: string): MarkType | undefined {
  return schema.marks[name];
}

function get_node_type(name: string): NodeType | undefined {
  return schema.nodes[name];
}

type PmCommand = (
  state: EditorState,
  dispatch?: (tr: Transaction) => void,
) => boolean;

function toggle_mark_command(name: string): PmCommand | null {
  const mark = get_mark_type(name);
  return mark ? toggleMark(mark) : null;
}

function toggle_heading(level: number): PmCommand {
  return (state, dispatch) => {
    const { parent } = state.selection.$from;
    const is_active =
      parent.type === schema.nodes.heading && parent.attrs["level"] === level;
    const command = is_active
      ? setBlockType(schema.nodes.paragraph)
      : setBlockType(schema.nodes.heading, { level });
    return command(state, dispatch);
  };
}

function insert_block(view: EditorView, block: Node): boolean {
  const { tr, selection } = view.state;
  if (insert_after_closed_container(tr, selection.to, block) === null) {
    tr.replaceSelectionWith(block);
  }
  view.dispatch(tr);
  return true;
}

function build_command(command: FormattingCommand): PmCommand | null {
  switch (command) {
    case "bold":
      return toggle_mark_command("strong");
    case "italic":
      return toggle_mark_command("em");
    case "strikethrough":
      return toggle_mark_command("strikethrough");
    case "code":
      return toggle_mark_command("code_inline");
    case "highlight":
      return toggle_mark_command("highlight");
    case "heading1":
      return toggle_heading(1);
    case "heading2":
      return toggle_heading(2);
    case "heading3":
      return toggle_heading(3);
    case "blockquote":
      return toggle_blockquote;
    case "bullet_list":
    case "ordered_list":
    case "task_list":
      return toggle_list(command);
    case "code_block":
      return toggle_code_block;
    default:
      return null;
  }
}

function execute_command(
  command: FormattingCommand,
  view: EditorView,
): boolean {
  normalize_source_in_place(view);
  const { state, dispatch } = view;

  switch (command) {
    case "undo":
      return undo(state, dispatch);
    case "redo":
      return redo(state, dispatch);

    case "bold":
    case "italic":
    case "strikethrough":
    case "code":
    case "highlight":
    case "heading1":
    case "heading2":
    case "heading3":
    case "blockquote":
    case "bullet_list":
    case "ordered_list":
    case "task_list":
    case "code_block": {
      const cmd = build_command(command);
      return cmd ? cmd(state, dispatch) : false;
    }

    case "link":
      return false;
    case "image":
      return false;

    case "table": {
      const table = get_node_type("table");
      const row = get_node_type("table_row");
      const cell = get_node_type("table_cell");
      const paragraph = get_node_type("paragraph");
      if (!table || !row || !cell || !paragraph) return false;
      const header_cell = get_node_type("table_header") ?? cell;
      const header_row = row.create(
        null,
        Array.from({ length: 3 }, (_, i) =>
          header_cell.create(
            null,
            paragraph.create(null, state.schema.text(`Col ${String(i + 1)}`)),
          ),
        ),
      );
      const body_row = row.create(
        null,
        Array.from({ length: 3 }, () => cell.create(null, paragraph.create())),
      );
      return insert_block(view, table.create(null, [header_row, body_row]));
    }
    case "horizontal_rule":
      return insert_block(view, schema.nodes.hr.create());

    default:
      return false;
  }
}

export function is_command_available(
  command: FormattingCommand,
  view: EditorView,
): boolean {
  const { state } = view;

  if (command === "undo") {
    try {
      return undo(state, undefined);
    } catch {
      return false;
    }
  }
  if (command === "redo") {
    try {
      return redo(state, undefined);
    } catch {
      return false;
    }
  }

  if (command === "link") {
    return link_selection_state(view).can_edit;
  }
  if (command === "image") {
    return !state.selection.$from.parent.type.spec.code;
  }
  if (command === "table" || command === "horizontal_rule") {
    return true;
  }

  return probe_command(command, state);
}

function probe_command(
  command: FormattingCommand,
  state: EditorState,
): boolean {
  try {
    return build_command(command)?.(state) ?? false;
  } catch {
    return false;
  }
}

const block_active_commands = new Set<FormattingCommand>([
  "heading1",
  "heading2",
  "heading3",
  "blockquote",
  "bullet_list",
  "ordered_list",
  "task_list",
  "code_block",
]);

const list_commands = new Set<FormattingCommand>([
  "bullet_list",
  "ordered_list",
  "task_list",
]);

function node_matches_command(
  command: FormattingCommand,
  node_name: string,
  attrs: Record<string, unknown>,
): boolean {
  switch (command) {
    case "heading1":
      return node_name === "heading" && attrs["level"] === 1;
    case "heading2":
      return node_name === "heading" && attrs["level"] === 2;
    case "heading3":
      return node_name === "heading" && attrs["level"] === 3;
    case "blockquote":
      return node_name === "blockquote";
    case "code_block":
      return node_name === "code_block";
    default:
      return false;
  }
}

export function is_block_command_active(
  command: FormattingCommand,
  view: EditorView,
): boolean {
  if (!block_active_commands.has(command)) return false;
  const { selection } = view.state;
  if (list_commands.has(command)) {
    return selected_list_kind(selection) === command;
  }
  const { $from } = selection;
  for (let depth = $from.depth; depth >= 0; depth--) {
    const node = $from.node(depth);
    if (node_matches_command(command, node.type.name, node.attrs)) return true;
  }
  return false;
}

export interface LinkSelectionState {
  can_edit: boolean;
  existing_href: string | null;
}

function find_link_mark(state: EditorState): Mark | null {
  const mark_type = get_mark_type("link");
  if (!mark_type) return null;
  const { $from } = state.selection;
  return $from.marks().find((m) => m.type === mark_type) ?? null;
}

export function link_selection_state(view: EditorView): LinkSelectionState {
  const { state } = view;
  const mark_type = get_mark_type("link");
  if (!mark_type) return { can_edit: false, existing_href: null };
  const existing = find_link_mark(state);
  if (existing) {
    return {
      can_edit: true,
      existing_href: String(existing.attrs["href"] ?? ""),
    };
  }
  return { can_edit: !state.selection.empty, existing_href: null };
}

export function apply_link(view: EditorView, href: string): void {
  const mark_type = get_mark_type("link");
  if (!mark_type) return;
  const { state } = view;
  const trimmed = href.trim();
  if (!trimmed) return;

  const existing_range = state.selection.empty
    ? mark_range_at_cursor(state, mark_type)
    : null;
  const from = existing_range ? existing_range.from : state.selection.from;
  const to = existing_range ? existing_range.to : state.selection.to;

  if (from === to) {
    const text = state.schema.text(trimmed, [
      mark_type.create({ href: trimmed }),
    ]);
    view.dispatch(state.tr.replaceSelectionWith(text, false));
    view.focus();
    return;
  }

  const tr = state.tr;
  tr.removeMark(from, to, mark_type);
  tr.addMark(from, to, mark_type.create({ href: trimmed }));
  view.dispatch(tr);
  view.focus();
}

export function remove_link(view: EditorView): void {
  const mark_type = get_mark_type("link");
  if (!mark_type) return;
  const { state } = view;
  const { from, to, empty } = state.selection;
  if (empty) {
    const range = mark_range_at_cursor(state, mark_type);
    if (!range) return;
    view.dispatch(state.tr.removeMark(range.from, range.to, mark_type));
  } else {
    view.dispatch(state.tr.removeMark(from, to, mark_type));
  }
  view.focus();
}

function mark_range_at_cursor(
  state: EditorState,
  mark_type: MarkType,
): { from: number; to: number } | null {
  const { $from } = state.selection;
  if (!mark_type.isInSet($from.marks())) return null;
  const parent = $from.parent;
  const parent_start = $from.start();
  let from = $from.pos;
  let to = $from.pos;
  parent.forEach((child, offset) => {
    const child_from = parent_start + offset;
    const child_to = child_from + child.nodeSize;
    if (!mark_type.isInSet(child.marks)) return;
    if (child_from <= $from.pos && $from.pos <= child_to) {
      from = Math.min(from, child_from);
      to = Math.max(to, child_to);
    }
  });
  return from < to ? { from, to } : null;
}

const IMAGE_MIME_BY_EXT: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  avif: "image/avif",
};

export async function pick_image_payload(): Promise<PastedImagePayload | null> {
  try {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const selected = await open({
      title: "Insert Image",
      multiple: false,
      directory: false,
      filters: [{ name: "Images", extensions: Object.keys(IMAGE_MIME_BY_EXT) }],
    });
    if (typeof selected !== "string") return null;
    const { convertFileSrc } = await import("@tauri-apps/api/core");
    const response = await fetch(convertFileSrc(selected));
    const bytes = new Uint8Array(await response.arrayBuffer());
    const file_name = selected.split(/[\\/]/).pop() ?? null;
    const ext = file_name?.split(".").pop()?.toLowerCase() ?? "";
    return {
      bytes,
      mime_type: IMAGE_MIME_BY_EXT[ext] ?? "application/octet-stream",
      file_name,
    };
  } catch {
    return null;
  }
}

export { execute_command as toggle_format };
