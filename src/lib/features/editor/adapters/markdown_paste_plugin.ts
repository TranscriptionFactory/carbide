import { Plugin, TextSelection } from "prosemirror-state";
import { Slice } from "prosemirror-model";
import type { Node } from "prosemirror-model";
import type { EditorView } from "prosemirror-view";
import {
  clipboard_link_url,
  is_bare_url,
  pick_paste_mode,
} from "./markdown_paste_utils";
import { detect_clipboard_source } from "$lib/features/editor/domain/detect_clipboard_source";
import { html_to_markdown } from "$lib/shared/html";

function is_list_node(node: Node): boolean {
  return node.type.name === "bullet_list" || node.type.name === "ordered_list";
}

function is_single_flat_list_item(content: Slice["content"]): boolean {
  if (content.childCount !== 1) return false;
  const list = content.firstChild;
  if (list === null || !is_list_node(list)) return false;
  if (list.childCount !== 1) return false;
  const item = list.firstChild;
  if (item === null || item.type.name !== "list_item") return false;
  let has_nested_list = false;
  item.content.forEach((child) => {
    if (is_list_node(child)) has_nested_list = true;
  });
  return !has_nested_list;
}

function is_single_list_block(content: Slice["content"]): boolean {
  if (content.childCount !== 1) return false;
  const list = content.firstChild;
  return list !== null && is_list_node(list);
}

function has_clipboard_files(data: DataTransfer): boolean {
  for (const item of Array.from(data.items)) {
    if (item.kind === "file") return true;
  }
  return false;
}

type ParseFn = (markdown: string) => { content: Slice["content"] };

export function insert_parsed_content(
  view: EditorView,
  source: string,
  parse_fn: ParseFn,
): boolean {
  if (source.trim() === "") return false;

  let doc: ReturnType<ParseFn>;
  try {
    doc = parse_fn(source);
  } catch {
    return false;
  }

  const is_single_textblock =
    doc.content.childCount === 1 &&
    doc.content.firstChild !== null &&
    doc.content.firstChild.isTextblock;

  const $from = view.state.selection.$from;
  const cursor_in_list = $from.depth > 0 && is_list_node($from.node(-1));

  let open_depth: number;
  if (is_single_textblock) {
    open_depth = 1;
  } else if (is_single_flat_list_item(doc.content)) {
    open_depth = 2;
  } else if (cursor_in_list && is_single_list_block(doc.content)) {
    open_depth = 2;
  } else {
    open_depth = 0;
  }

  try {
    view.dispatch(
      view.state.tr.replaceSelection(
        new Slice(doc.content, open_depth, open_depth),
      ),
    );
  } catch {
    try {
      const paragraph_type = view.state.schema.nodes.paragraph;
      if (!paragraph_type) return false;
      const text_node = view.state.schema.text(source);
      const paragraph = paragraph_type.create(null, text_node);
      view.dispatch(view.state.tr.replaceSelectionWith(paragraph, false));
    } catch {
      return false;
    }
  }
  return true;
}

function is_only_a_url({ content }: Slice): boolean {
  let text = "";
  let has_other_nodes = false;
  content.forEach((node) => {
    text += node.text ?? "";
    if (!node.isText) has_other_nodes = true;
  });
  return !has_other_nodes && text === text.trim() && is_bare_url(text);
}

function link_selected_text(view: EditorView, clipboard_text: string): boolean {
  const { selection, schema, tr } = view.state;
  const link_type = schema.marks.link;
  const url = clipboard_link_url(clipboard_text);
  if (!link_type || !url) return false;
  if (!(selection instanceof TextSelection) || selection.empty) return false;

  const { $from, $to, from, to } = selection;
  if (!$from.sameParent($to) || !$from.parent.type.allowsMarkType(link_type))
    return false;

  const link = link_type.create({ href: url });
  if (is_only_a_url($from.parent.slice($from.parentOffset, $to.parentOffset))) {
    tr.replaceWith(from, to, schema.text(url, [link]));
  } else {
    tr.removeMark(from, to, link_type).addMark(from, to, link);
  }
  tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(to)));
  view.dispatch(tr.scrollIntoView());
  return true;
}

async function read_and_paste_async(
  view: EditorView,
  parse_fn: ParseFn,
): Promise<void> {
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim() || link_selected_text(view, text)) return;
    const source = text.replace(/\r\n/g, "\n");
    insert_parsed_content(view, source, parse_fn);
  } catch {
    /* permission denied or unavailable — no-op */
  }
}

export function create_markdown_paste_prose_plugin(
  parse_fn: (markdown: string) => { content: Slice["content"] },
): Plugin {
  return new Plugin({
    props: {
      clipboardTextParser: (text, _$context, _plain, view) => {
        if (!text.trim() || !view) return Slice.empty;
        try {
          const doc = parse_fn(text.replace(/\r\n/g, "\n"));
          return new Slice(doc.content, 0, 0);
        } catch {
          return Slice.empty;
        }
      },
      handlePaste: (view, event) => {
        const editable = view.props.editable?.(view.state);
        const { clipboardData } = event;
        if (!editable || !clipboardData) return false;

        const current_node = view.state.selection.$from.node();
        if (current_node.type.spec.code) return false;

        const text_markdown = clipboardData.getData("text/markdown");
        const text_plain = clipboardData.getData("text/plain");
        const text_html = clipboardData.getData("text/html");

        if (text_markdown.trim() === "" && link_selected_text(view, text_plain))
          return true;

        const clipboard_source = detect_clipboard_source(clipboardData);
        const mode = pick_paste_mode(
          { text_markdown, text_plain, text_html },
          clipboard_source,
        );

        if (mode === "native") return false;

        if (mode === "none") {
          if (text_plain.trim() !== "") {
            return insert_parsed_content(
              view,
              text_plain.replace(/\r\n/g, "\n"),
              parse_fn,
            );
          }
          if (!has_clipboard_files(clipboardData)) {
            event.preventDefault();
            void read_and_paste_async(view, parse_fn);
            return true;
          }
          return false;
        }

        if (mode === "url") {
          const url = text_plain.trim();
          const link_mark = view.state.schema.marks.link;
          if (!link_mark) return false;
          const mark = link_mark.create({ href: url });
          const text_node = view.state.schema.text(url, [mark]);
          const tr = view.state.tr.replaceSelectionWith(text_node, false);
          view.dispatch(tr);
          return true;
        }

        if (mode !== "markdown" && mode !== "html") return false;

        let source: string;
        if (mode === "html") {
          try {
            source = html_to_markdown(text_html).replace(/\r\n/g, "\n");
          } catch {
            return false;
          }
        } else {
          source = (
            text_markdown.trim() !== "" ? text_markdown : text_plain
          ).replace(/\r\n/g, "\n");
        }

        return insert_parsed_content(view, source, parse_fn);
      },
    },
  });
}
