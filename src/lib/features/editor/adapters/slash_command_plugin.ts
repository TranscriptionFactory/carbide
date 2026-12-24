import {
  Plugin,
  PluginKey,
  TextSelection,
  EditorState,
  type Transaction,
} from "prosemirror-state";
import {
  Fragment,
  type Node as PmNode,
  type ResolvedPos,
} from "prosemirror-model";
import type { EditorView } from "prosemirror-view";
import {
  create_cursor_anchor,
  position_suggest_dropdown,
  scroll_selected_into_view,
  attach_outside_dismiss,
  mount_dropdown,
  destroy_dropdown,
} from "./suggest_dropdown_utils";
import { fuzzy_score_fields } from "$lib/shared/utils/fuzzy_score";
import {
  HTML_BLANK_SCAFFOLD,
  HTML_EMBED_STARTERS,
} from "$lib/shared/html/html_starters";
import {
  smart_block_body,
  type SmartBlockScaffoldType,
} from "$lib/features/smart_blocks";
import { PREVIEW_BUILDERS, build_preview } from "./slash_command_previews";
import {
  in_closed_container,
  insert_after_closed_container,
  selected_list_kind,
  toggle_list,
  type ListKind,
} from "./block_transforms";
import {
  are_inline_properties_shown,
  mark_frontmatter_inserted,
} from "./frontmatter_view_plugin";
import { code_block_from_inline } from "./inline_source_text";
import { inline_text } from "./inline_text";
import { pick_image_payload } from "./formatting_toolbar_commands";
import type { PastedImagePayload } from "$lib/shared/types/editor";
import {
  detect_intentional_mouse_movement,
  type MouseMovementSnapshot,
} from "$lib/shared/utils/mouse_movement";

export const slash_plugin_key = new PluginKey("slash-command");

export type SlashState = {
  active: boolean;
  query: string;
  from: number;
  selected_index: number;
  filtered: SlashCommand[];
};

export type SlashCommand = {
  id: string;
  label: string;
  description: string;
  icon: string;
  keywords: string[];
  insert: (view: EditorView, slash_from: number) => void;
  is_available?: (state: EditorState) => boolean;
  source?: "builtin" | "plugin";
  plugin_name?: string;
  preview?: () => HTMLElement;
};

export type SlashCommandConfig = {
  get_plugin_commands?: () => SlashCommand[];
  on_image_payload?: ((payload: PastedImagePayload) => void) | undefined;
};

const EMPTY_STATE: SlashState = {
  active: false,
  query: "",
  from: 0,
  selected_index: 0,
  filtered: [],
};

export function extract_slash_query_from_state(
  state: EditorState,
): { query: string; from: number } | null {
  const { selection } = state;
  if (!selection.empty) return null;

  const { $from } = selection;
  if (!$from.parent.isTextblock) return null;
  if ($from.parent.type.name === "code_block") return null;
  if ($from.parent.type.name === "math_block") return null;

  const text = inline_text($from.parent, $from.parentOffset);
  const first_non_whitespace_index = text.search(/\S/);
  if (first_non_whitespace_index === -1) return null;
  if (text[first_non_whitespace_index] !== "/") return null;
  if ($from.parentOffset <= first_non_whitespace_index) return null;

  return {
    query: text.slice(first_non_whitespace_index + 1),
    from: $from.start(),
  };
}

function extract_slash_query(
  view: EditorView,
): { query: string; from: number } | null {
  return extract_slash_query_from_state(view.state);
}

export function filter_commands(
  all: SlashCommand[],
  query: string,
): SlashCommand[] {
  const normalized_query = query.trim();
  if (!normalized_query) return all;
  return all
    .map((cmd) => ({
      cmd,
      score: fuzzy_score_fields(normalized_query, [
        cmd.id,
        cmd.label,
        ...cmd.keywords,
      ]),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((entry) => entry.cmd);
}

function content_for_block(state: EditorState): Fragment {
  const { $from } = state.selection;
  if (in_closed_container($from)) return Fragment.empty;
  return $from.parent.content.cut($from.parentOffset);
}

function block_after_cursor(state: EditorState): PmNode {
  const { parent } = state.selection.$from;
  const rest = content_for_block(state);
  return parent.type.name === "heading" && rest.size > 0
    ? parent.copy(rest)
    : state.schema.node("paragraph", null, rest);
}

// A list item starts with a paragraph. A different block goes below an empty
// one, which the serializer writes as `- ## Title`.
function starts_list_item($pos: ResolvedPos): boolean {
  return $pos.node(-1).type.name === "list_item" && $pos.index(-1) === 0;
}

function replace_line(
  state: EditorState,
  from: number,
  blocks: PmNode | PmNode[],
): { tr: Transaction; start: number } {
  const $pos = state.doc.resolve(from);
  if (in_closed_container($pos)) {
    const tr = state.tr.delete(from, state.selection.from);
    const start = insert_after_closed_container(tr, from, blocks);
    if (start !== null) return { tr, start };
  }
  const start = $pos.before();
  if (starts_list_item($pos)) {
    const lead = state.schema.node("paragraph");
    const content = Fragment.from(lead).append(Fragment.from(blocks));
    const tr = state.tr.replaceWith(start, $pos.after(), content);
    return { tr, start: start + lead.nodeSize };
  }
  return { tr: state.tr.replaceWith(start, $pos.after(), blocks), start };
}

function dispatch_with_cursor_after(
  view: EditorView,
  tr: Transaction,
  pos: number,
): void {
  const sel = TextSelection.findFrom(tr.doc.resolve(pos), 1);
  if (sel) tr.setSelection(sel);
  view.dispatch(tr.scrollIntoView());
}

function insert_in_place_of_line(
  view: EditorView,
  from: number,
  blocks: PmNode | PmNode[],
): void {
  const { tr, start } = replace_line(view.state, from, blocks);
  dispatch_with_cursor_after(view, tr, start + 1);
}

function make_heading_insert(level: number) {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const heading_type = state.schema.nodes["heading"];
    if (!heading_type) return;
    const $from = state.doc.resolve(from);
    if (in_closed_container($from) || starts_list_item($from)) {
      const content = content_for_block(state);
      const heading = heading_type.create({ level }, content);
      insert_in_place_of_line(view, from, heading);
      return;
    }
    const cursor = state.selection.from;
    const tr = state.tr
      .delete(from, cursor)
      .setBlockType(from, from, heading_type, { level });
    view.dispatch(tr.scrollIntoView());
  };
}

function find_last_code_block_language(
  doc: import("prosemirror-model").Node,
): string {
  let last_language = "";
  doc.descendants((node) => {
    if (node.type.name === "code_block" && node.attrs["language"]) {
      last_language = node.attrs["language"] as string;
    }
    return true;
  });
  return last_language;
}

function make_code_block_insert() {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const code_type = state.schema.nodes["code_block"];
    if (!code_type) return;
    const language = find_last_code_block_language(state.doc);
    const $from = state.doc.resolve(from);
    const index = $from.index(-1);
    if (
      !in_closed_container($from) &&
      !starts_list_item($from) &&
      !$from.node(-1).canReplaceWith(index, index + 1, code_type)
    ) {
      view.dispatch(state.tr.delete(from, state.selection.from));
      return;
    }
    const code = code_block_from_inline(
      code_type,
      language,
      content_for_block(state),
    );
    const { tr, start } = replace_line(state, from, code);
    tr.setSelection(TextSelection.create(tr.doc, start + 1));
    view.dispatch(tr.scrollIntoView());
  };
}

function make_blockquote_insert() {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const bq = state.schema.nodes["blockquote"];
    if (!bq) return;

    insert_in_place_of_line(
      view,
      from,
      bq.create(null, block_after_cursor(state)),
    );
  };
}

function make_callout_insert(callout_type: string) {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const callout = state.schema.nodes["callout"];
    const callout_title = state.schema.nodes["callout_title"];
    const callout_body = state.schema.nodes["callout_body"];
    if (!callout || !callout_title || !callout_body) return;

    const title_text =
      callout_type.charAt(0).toUpperCase() + callout_type.slice(1);
    const node = callout.create({ callout_type }, [
      callout_title.create(null, state.schema.text(title_text)),
      callout_body.create(null, block_after_cursor(state)),
    ]);
    const { tr, start } = replace_line(state, from, node);
    const title_start = start + 2;
    tr.setSelection(
      TextSelection.create(
        tr.doc,
        title_start,
        title_start + title_text.length,
      ),
    );
    view.dispatch(tr.scrollIntoView());
  };
}

function change_item_list(
  view: EditorView,
  from: number,
  kind: ListKind,
): boolean {
  if (!starts_list_item(view.state.doc.resolve(from))) return false;
  const tr = view.state.tr.delete(from, view.state.selection.from);
  if (selected_list_kind(tr.selection) !== kind) {
    const { doc, selection } = tr;
    toggle_list(kind)(EditorState.create({ doc, selection }), (change) => {
      for (const step of change.steps) tr.step(step);
    });
  }
  view.dispatch(tr.scrollIntoView());
  return true;
}

function make_list_insert(list_type_name: "bullet_list" | "ordered_list") {
  return (view: EditorView, from: number) => {
    if (change_item_list(view, from, list_type_name)) return;
    const { state } = view;
    const list = state.schema.nodes[list_type_name];
    const item = state.schema.nodes["list_item"];
    const para = state.schema.nodes["paragraph"];
    if (!list || !item || !para) return;

    insert_in_place_of_line(
      view,
      from,
      list.create(
        null,
        item.create(null, para.create(null, content_for_block(state))),
      ),
    );
  };
}

function make_todo_insert() {
  return (view: EditorView, from: number) => {
    if (change_item_list(view, from, "task_list")) return;
    const { state } = view;
    const list = state.schema.nodes["bullet_list"];
    const item = state.schema.nodes["list_item"];
    const para = state.schema.nodes["paragraph"];
    if (!list || !item || !para) return;

    const item_spec_attrs = item.spec.attrs ?? {};
    const item_attrs = Object.prototype.hasOwnProperty.call(
      item_spec_attrs,
      "checked",
    )
      ? { checked: false, task_status: "todo" }
      : null;

    insert_in_place_of_line(
      view,
      from,
      list.create(
        null,
        item.create(item_attrs, para.create(null, content_for_block(state))),
      ),
    );
  };
}

function make_table_insert() {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const { nodes: n } = state.schema;
    const table = n["table"];
    const row = n["table_row"];
    const header = n["table_header"];
    const cell = n["table_cell"];
    const para = n["paragraph"];
    if (!table || !row || !header || !cell || !para) return;

    const header_row = row.create(null, [
      header.create(null, para.create(null, state.schema.text("Col 1"))),
      header.create(null, para.create(null, state.schema.text("Col 2"))),
    ]);
    const body_row = row.create(null, [
      cell.create(null, para.create()),
      cell.create(null, para.create()),
    ]);

    insert_in_place_of_line(view, from, [
      table.create(null, [header_row, body_row]),
      block_after_cursor(state),
    ]);
  };
}

function make_math_block_insert() {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const math_type = state.schema.nodes["math_block"];
    if (!math_type) return;

    insert_in_place_of_line(view, from, [
      math_type.create({ value: "" }),
      block_after_cursor(state),
    ]);
  };
}

function make_divider_insert() {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const hr = state.schema.nodes["hr"];
    if (!hr) return;

    insert_in_place_of_line(view, from, [
      hr.create(),
      block_after_cursor(state),
    ]);
  };
}

function make_collapsible_insert() {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const details = state.schema.nodes["details_block"];
    const summary = state.schema.nodes["details_summary"];
    const content = state.schema.nodes["details_content"];
    const para = state.schema.nodes["paragraph"];
    if (!details || !summary || !content || !para) return;

    insert_in_place_of_line(view, from, [
      details.create({ open: true }, [
        summary.create(null, state.schema.text("Details")),
        content.create(null, block_after_cursor(state)),
      ]),
      para.create(),
    ]);
  };
}

function make_frontmatter_insert() {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const fm_type = state.schema.nodes["frontmatter"];
    if (!fm_type) return;
    if (state.doc.firstChild?.type.name === "frontmatter") return;

    const tr = state.tr
      .delete(from, state.selection.from)
      .insert(0, fm_type.create());
    view.dispatch(mark_frontmatter_inserted(tr).scrollIntoView());
  };
}

function make_smart_block_insert(type: SmartBlockScaffoldType) {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const code_type = state.schema.nodes["code_block"];
    if (!code_type) return;

    const body = smart_block_body(type);
    const node =
      body.length > 0
        ? code_type.create({ language: type }, state.schema.text(body))
        : code_type.create({ language: type });

    insert_in_place_of_line(view, from, [node, block_after_cursor(state)]);
  };
}
function make_html_embed_insert(source: string) {
  return (view: EditorView, from: number) => {
    const { state } = view;
    const code_type = state.schema.nodes["code_block"];
    if (!code_type) return;

    const node = code_type.create(
      { language: "html", meta: "preview" },
      state.schema.text(source),
    );

    insert_in_place_of_line(view, from, [node, block_after_cursor(state)]);
  };
}

function make_image_pick_insert(
  on_image_payload: (payload: PastedImagePayload) => void,
) {
  return (view: EditorView, from: number) => {
    const { state } = view;
    view.dispatch(state.tr.delete(from, state.selection.from));
    void pick_image_payload().then((payload) => {
      if (payload) on_image_payload(payload);
    });
  };
}

function make_note_embed_insert() {
  return (view: EditorView, from: number) => {
    const { state } = view;
    view.dispatch(state.tr.insertText("![[", from, state.selection.from));
  };
}

function image_command(
  on_image_payload: (payload: PastedImagePayload) => void,
): SlashCommand {
  return {
    id: "image",
    label: "Image",
    description: "Insert an image from disk",
    icon: "🖼️",
    keywords: ["image", "picture", "photo", "img", "upload", "file"],
    insert: make_image_pick_insert(on_image_payload),
  };
}

export function create_commands(
  config: SlashCommandConfig = {},
): SlashCommand[] {
  const commands: SlashCommand[] = [
    {
      id: "h1",
      label: "Heading 1",
      description: "Large section heading",
      icon: "H1",
      keywords: ["heading", "h1", "title", "large"],
      insert: make_heading_insert(1),
    },
    {
      id: "h2",
      label: "Heading 2",
      description: "Medium section heading",
      icon: "H2",
      keywords: ["heading", "h2", "subtitle", "medium"],
      insert: make_heading_insert(2),
    },
    {
      id: "h3",
      label: "Heading 3",
      description: "Small section heading",
      icon: "H3",
      keywords: ["heading", "h3", "small"],
      insert: make_heading_insert(3),
    },
    {
      id: "h4",
      label: "Heading 4",
      description: "Sub-section heading",
      icon: "H4",
      keywords: ["heading", "h4"],
      insert: make_heading_insert(4),
    },
    {
      id: "h5",
      label: "Heading 5",
      description: "Minor heading",
      icon: "H5",
      keywords: ["heading", "h5"],
      insert: make_heading_insert(5),
    },
    {
      id: "h6",
      label: "Heading 6",
      description: "Minor heading",
      icon: "H6",
      keywords: ["heading", "h6"],
      insert: make_heading_insert(6),
    },
    {
      id: "code",
      label: "Code Block",
      description: "Code with syntax highlighting",
      icon: "</>",
      keywords: ["code", "block", "pre", "fence", "snippet", "syntax"],
      insert: make_code_block_insert(),
    },
    {
      id: "table",
      label: "Table",
      description: "Grid with rows and columns",
      icon: "⊞",
      keywords: ["table", "grid", "spreadsheet", "data"],
      insert: make_table_insert(),
    },
    {
      id: "bullet",
      label: "Bullet List",
      description: "Unordered list of items",
      icon: "•",
      keywords: ["bullet", "list", "unordered", "ul", "items"],
      insert: make_list_insert("bullet_list"),
    },
    {
      id: "ordered",
      label: "Ordered List",
      description: "Numbered list of items",
      icon: "#",
      keywords: ["ordered", "list", "numbered", "ol", "number"],
      insert: make_list_insert("ordered_list"),
    },
    {
      id: "todo",
      label: "Task List",
      description: "Checklist item with a checkbox",
      icon: "☐",
      keywords: ["task", "todo", "checkbox", "check", "list"],
      insert: make_todo_insert(),
    },
    {
      id: "query",
      label: "Note List",
      description: "Plain list of notes or sections matching a query",
      icon: "🔍",
      keywords: [
        "query",
        "list",
        "notes",
        "sections",
        "smart",
        "live",
        "embed",
      ],
      insert: make_smart_block_insert("query"),
    },
    {
      id: "base",
      label: "Base View",
      description:
        "Table, kanban, calendar or tree of notes matching a query, with properties",
      icon: "🗃️",
      keywords: [
        "base",
        "bases",
        "smart",
        "table",
        "kanban",
        "embed",
        "database",
        "view",
      ],
      insert: make_smart_block_insert("base"),
    },
    {
      id: "backlinks",
      label: "Backlinks",
      description: "Live list of notes that link here",
      icon: "🔗",
      keywords: ["backlinks", "links", "block", "smart", "embed"],
      insert: make_smart_block_insert("backlinks"),
    },
    {
      id: "task-query",
      label: "Task Query",
      description: "Live query of tasks from your vault",
      icon: "✅",
      keywords: ["task", "query", "filter", "search", "tasks"],
      insert: make_smart_block_insert("tasks"),
    },
    ...(config.on_image_payload
      ? [image_command(config.on_image_payload)]
      : []),
    {
      id: "embed",
      label: "Embed Note",
      description: "Embed another note inline",
      icon: "📄",
      keywords: ["embed", "note", "transclude", "wiki", "link"],
      insert: make_note_embed_insert(),
    },
    {
      id: "html-blank",
      label: "Blank HTML Embed",
      description: "Empty HTML scaffold rendered as a live preview",
      icon: "</>",
      keywords: ["html", "embed", "iframe", "widget", "blank", "scaffold"],
      insert: make_html_embed_insert(HTML_BLANK_SCAFFOLD),
    },
    ...HTML_EMBED_STARTERS.map(
      (starter): SlashCommand => ({
        id: starter.id,
        label: starter.label,
        description: starter.description,
        icon: "</>",
        keywords: [
          ...new Set([
            "html",
            "embed",
            "iframe",
            "widget",
            ...starter.keywords,
          ]),
        ],
        insert: make_html_embed_insert(starter.source),
      }),
    ),
    {
      id: "blockquote",
      label: "Blockquote",
      description: "Indented quote or callout",
      icon: "❝",
      keywords: ["quote", "blockquote", "cite"],
      insert: make_blockquote_insert(),
    },
    {
      id: "callout-note",
      label: "Note Callout",
      description: "Informational callout block",
      icon: "📝",
      keywords: ["callout", "admonition", "note", "info"],
      insert: make_callout_insert("note"),
    },
    {
      id: "callout-warning",
      label: "Warning Callout",
      description: "Warning or caution callout",
      icon: "⚠️",
      keywords: ["callout", "warning", "caution", "alert"],
      insert: make_callout_insert("warning"),
    },
    {
      id: "callout-tip",
      label: "Tip Callout",
      description: "Helpful tip or hint",
      icon: "💡",
      keywords: ["callout", "tip", "hint", "suggestion"],
      insert: make_callout_insert("tip"),
    },
    {
      id: "callout-important",
      label: "Important Callout",
      description: "Important information callout",
      icon: "📌",
      keywords: ["callout", "important", "critical"],
      insert: make_callout_insert("important"),
    },
    {
      id: "callout-example",
      label: "Example Callout",
      description: "Example or illustration callout",
      icon: "🧪",
      keywords: ["callout", "example", "demo"],
      insert: make_callout_insert("example"),
    },
    {
      id: "divider",
      label: "Divider",
      description: "Horizontal rule to separate sections",
      icon: "—",
      keywords: ["divider", "hr", "horizontal", "rule", "separator", "line"],
      insert: make_divider_insert(),
    },
    {
      id: "math",
      label: "Math Block",
      description: "Block math equation using LaTeX",
      icon: "∑",
      keywords: ["math", "latex", "equation", "formula", "block", "katex"],
      insert: make_math_block_insert(),
    },
    {
      id: "collapsible",
      label: "Collapsible Section",
      description: "Foldable details/summary block",
      icon: "▸",
      keywords: [
        "collapse",
        "fold",
        "details",
        "summary",
        "toggle",
        "accordion",
      ],
      insert: make_collapsible_insert(),
    },
    {
      id: "frontmatter",
      label: "Properties",
      description: "Add note properties and frontmatter",
      icon: "🏷",
      keywords: ["frontmatter", "properties", "metadata", "yaml", "tags"],
      insert: make_frontmatter_insert(),
      is_available: (state) =>
        state.doc.firstChild?.type.name !== "frontmatter" &&
        are_inline_properties_shown(state),
    },
  ];

  return commands.map((cmd) => {
    const preview = PREVIEW_BUILDERS[cmd.id];
    return preview ? { ...cmd, preview } : cmd;
  });
}

function scroll_selected_in_list(menu: HTMLElement, index: number): void {
  const list = menu.querySelector<HTMLElement>(".SlashMenu__list");
  if (list) scroll_selected_into_view(list, index);
}

let menu_id_counter = 0;

export function create_menu_el(): {
  menu: HTMLElement;
  live_region: HTMLElement;
} {
  const menu = document.createElement("div");
  menu.className = "SlashMenu";
  menu.dataset.show = "false";
  menu.dataset.menuId = String(++menu_id_counter);

  const live_region = document.createElement("span");
  live_region.className = "SlashMenu__live-region";
  live_region.setAttribute("aria-live", "polite");
  live_region.setAttribute("aria-atomic", "true");
  menu.appendChild(live_region);

  return { menu, live_region };
}

function option_id(menu_id: string, index: number): string {
  return `slash-menu-${menu_id}-option-${String(index)}`;
}

// Scrolling moves rows under a stationary cursor, which fires hover events
// with unchanged coordinates; ignore those so scroll and hover don't fight.
let last_mouse_snapshot: MouseMovementSnapshot | null = null;

export function render_items(
  menu: HTMLElement,
  live_region: HTMLElement,
  state: SlashState,
  on_select: (index: number) => void,
  on_click: (cmd: SlashCommand) => void,
  preview_cache: Map<string, HTMLElement>,
): void {
  const mid = menu.dataset.menuId ?? "0";

  const existing_list = menu.querySelector(".SlashMenu__list");
  const existing_preview = menu.querySelector(".SlashMenu__preview");
  const prev_scroll_top =
    existing_list instanceof HTMLElement ? existing_list.scrollTop : 0;
  existing_list?.remove();
  existing_preview?.remove();

  if (state.filtered.length === 0) {
    live_region.textContent = "No results";
    return;
  }

  const list = document.createElement("div");
  list.className = "SlashMenu__list scroll-fade-mask";
  list.setAttribute("role", "listbox");
  list.setAttribute("aria-label", "Slash commands");

  const active_id = option_id(mid, state.selected_index);
  list.setAttribute("aria-activedescendant", active_id);

  for (let i = 0; i < state.filtered.length; i++) {
    const cmd = state.filtered[i];
    if (!cmd) continue;

    const row = document.createElement("button");
    row.type = "button";
    row.id = option_id(mid, i);
    row.className = "SlashMenu__item";
    row.setAttribute("role", "option");
    row.setAttribute("aria-selected", String(i === state.selected_index));
    if (i === state.selected_index)
      row.classList.add("SlashMenu__item--selected");

    const icon_el = document.createElement("span");
    icon_el.className = "SlashMenu__icon";
    icon_el.textContent = cmd.icon;
    row.appendChild(icon_el);

    const text_el = document.createElement("span");
    text_el.className = "SlashMenu__text";

    const label_el = document.createElement("span");
    label_el.className = "SlashMenu__label";
    label_el.textContent = cmd.label;
    text_el.appendChild(label_el);

    const desc_el = document.createElement("span");
    desc_el.className = "SlashMenu__desc";
    desc_el.textContent = cmd.description;
    text_el.appendChild(desc_el);

    if (cmd.source === "plugin" && cmd.plugin_name) {
      const badge_el = document.createElement("span");
      badge_el.className = "SlashMenu__badge";
      badge_el.textContent = cmd.plugin_name;
      text_el.appendChild(badge_el);
    }

    row.appendChild(text_el);

    row.addEventListener("mousemove", (e) => {
      const decision = detect_intentional_mouse_movement(
        e,
        last_mouse_snapshot,
      );
      last_mouse_snapshot = decision.snapshot;
      if (decision.moved && i !== state.selected_index) on_select(i);
    });
    row.addEventListener("mousedown", (e) => {
      e.preventDefault();
      on_click(cmd);
    });

    list.appendChild(row);
  }

  menu.insertBefore(list, live_region.nextSibling);
  list.scrollTop = prev_scroll_top;

  const selected = state.filtered[state.selected_index];
  if (!selected) return;

  live_region.textContent = selected.label;

  const preview = document.createElement("div");
  preview.className = "SlashMenu__preview";
  preview.setAttribute("aria-hidden", "true");
  preview.addEventListener("mousedown", (e) => e.preventDefault());

  const frame = document.createElement("div");
  frame.className = "SlashMenu__preview-frame";
  frame.appendChild(build_preview(selected, preview_cache));

  preview.appendChild(frame);
  menu.appendChild(preview);
}

export function create_slash_command_prose_plugin(
  config?: SlashCommandConfig,
): Plugin {
  const builtin_commands = create_commands(config);
  const preview_cache = new Map<string, HTMLElement>();

  let slash_state: SlashState = EMPTY_STATE;
  let menu: HTMLElement | null = null;
  let live_region: HTMLElement | null = null;
  let accept_fn: ((cmd: SlashCommand) => void) | null = null;
  let detach_dismiss: (() => void) | null = null;
  let dismissed: { query: string; from: number } | null = null;

  function dismiss(): void {
    if (slash_state.active) {
      dismissed = { query: slash_state.query, from: slash_state.from };
    }
    slash_state = EMPTY_STATE;
    if (menu) menu.style.display = "none";
  }

  function do_render(): void {
    if (!menu || !live_region) return;
    render_items(
      menu,
      live_region,
      slash_state,
      (index) => {
        slash_state = { ...slash_state, selected_index: index };
        do_render();
      },
      (cmd) => accept_fn?.(cmd),
      preview_cache,
    );
  }

  return new Plugin({
    key: slash_plugin_key,

    view(editor_view) {
      const created = create_menu_el();
      menu = created.menu;
      live_region = created.live_region;
      mount_dropdown(menu);

      accept_fn = (cmd) => {
        const from = slash_state.from;
        slash_state = EMPTY_STATE;
        if (menu) menu.style.display = "none";
        cmd.insert(editor_view, from);
        editor_view.focus();
      };

      detach_dismiss = attach_outside_dismiss(menu, editor_view.dom, dismiss);

      return {
        update(view) {
          const result = extract_slash_query(view);

          if (!result) {
            dismissed = null;
            if (slash_state.active) {
              slash_state = EMPTY_STATE;
              if (menu) menu.style.display = "none";
            }
            return;
          }

          const query = result.query.trim();
          if (dismissed?.query === query && dismissed.from === result.from) {
            return;
          }
          dismissed = null;
          const plugin_commands = config?.get_plugin_commands?.() ?? [];
          const all_commands = [...builtin_commands, ...plugin_commands];
          const available = all_commands.filter(
            (cmd) => !cmd.is_available || cmd.is_available(view.state),
          );
          const filtered = filter_commands(available, query);
          const prev_index = slash_state.selected_index;
          const prev_query = slash_state.query;
          const was_active = slash_state.active;

          slash_state = {
            active: true,
            query,
            from: result.from,
            selected_index:
              query !== prev_query
                ? 0
                : Math.min(prev_index, Math.max(0, filtered.length - 1)),
            filtered,
          };

          do_render();

          if (menu && (!was_active || query !== prev_query)) {
            scroll_selected_in_list(menu, slash_state.selected_index);
          }

          if (menu && filtered.length > 0) {
            const anchor = create_cursor_anchor(view);
            menu.style.display = "block";
            position_suggest_dropdown(menu, anchor);
          } else if (menu) {
            menu.style.display = "none";
          }
        },

        destroy() {
          destroy_dropdown(menu, detach_dismiss);
          menu = null;
          live_region = null;
          detach_dismiss = null;
          accept_fn = null;
        },
      };
    },

    props: {
      handleKeyDown(_view, event) {
        if (!slash_state.active || slash_state.filtered.length === 0 || !menu) {
          return false;
        }

        if (event.key === "ArrowDown") {
          event.preventDefault();
          slash_state = {
            ...slash_state,
            selected_index:
              (slash_state.selected_index + 1) % slash_state.filtered.length,
          };
          do_render();
          scroll_selected_in_list(menu, slash_state.selected_index);
          return true;
        }

        if (event.key === "ArrowUp") {
          event.preventDefault();
          slash_state = {
            ...slash_state,
            selected_index:
              (slash_state.selected_index - 1 + slash_state.filtered.length) %
              slash_state.filtered.length,
          };
          do_render();
          scroll_selected_in_list(menu, slash_state.selected_index);
          return true;
        }

        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          const cmd = slash_state.filtered[slash_state.selected_index];
          if (cmd) accept_fn?.(cmd);
          return true;
        }

        if (event.key === "Escape") {
          event.preventDefault();
          dismiss();
          return true;
        }

        return false;
      },
    },
  });
}
