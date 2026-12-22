import { join_image_alt_width } from "../domain/image_size";
import type { Node as PmNode, Mark } from "prosemirror-model";
import type { Root, RootContent, PhrasingContent } from "mdast";
import {
  format_wiki_embed_options,
  serialize_embed_fragment,
} from "./file_embed_plugin";
import { serialize_web_embed, serialize_video } from "./html_embed";
import { format_table_meta_comment } from "./remark_plugins/remark_table_meta";
import { set_fence_height_token, set_meta_token } from "./code_preview";
import { format_wiki_source } from "$lib/features/editor/domain/wiki_link";
import { format_footnote_ref } from "$lib/features/editor/domain/footnotes";
import { is_inline_html_break } from "$lib/shared/html";
import { schema } from "./schema";

type MdastNode = Record<string, unknown> & { type: string };

interface InlineTextItem {
  kind: "text";
  value: string;
  marks: readonly Mark[];
}

interface InlineNodeItem {
  kind: "node";
  pm_node: PmNode;
  marks: readonly Mark[];
}

type InlineItem = InlineTextItem | InlineNodeItem;

function convert_leaf(item: InlineItem): PhrasingContent {
  if (item.kind === "text") {
    return { type: "text", value: item.value } as PhrasingContent;
  }
  return convert_inline_pm_node(item.pm_node);
}

// The stringifier turns a line ending before an `html` node into a space so
// the tag can't open an HTML block. Raw source that is not a tag can't either,
// nor can `<br>` inside a paragraph, so both keep their own type and their
// line ending.
function convert_raw_inline(value: string): PhrasingContent {
  const is_tag = value.startsWith("<") && !is_inline_html_break(value);
  const type = is_tag ? "html" : "rawInline";
  return { type, value } as PhrasingContent;
}

function convert_inline_pm_node(node: PmNode): PhrasingContent {
  switch (node.type.name) {
    case "hardbreak":
      return { type: "break" } as PhrasingContent;
    case "math_inline":
      return {
        type: "inlineMath",
        value: node.textContent,
      } as unknown as PhrasingContent;
    case "image":
      return {
        type: "image",
        url: (node.attrs["src"] as string) || "",
        alt: join_image_alt_width(
          (node.attrs["alt"] as string) || "",
          node.attrs["width"],
        ),
        title: (node.attrs["title"] as string) || null,
      } as PhrasingContent;
    case "raw_inline":
      return convert_raw_inline((node.attrs["value"] as string) || "");
    case "footnote_ref":
      return {
        type: "html",
        value:
          (node.attrs["raw"] as string) ||
          format_footnote_ref((node.attrs["label"] as string) || ""),
      } as PhrasingContent;
    default:
      return { type: "text", value: node.textContent } as PhrasingContent;
  }
}

function phrasing_text(nodes: PhrasingContent[]): string {
  return nodes
    .map((node) => {
      if ("value" in node && typeof node.value === "string") return node.value;
      if ("children" in node && Array.isArray(node.children)) {
        return phrasing_text(node.children as PhrasingContent[]);
      }
      return "";
    })
    .join("");
}

function wrap_in_mdast_mark(
  mark: Mark,
  children: PhrasingContent[],
): PhrasingContent | null {
  switch (mark.type.name) {
    case "em":
      return { type: "emphasis", children } as PhrasingContent;
    case "strong":
      return { type: "strong", children } as PhrasingContent;
    case "strikethrough":
      return { type: "delete", children } as PhrasingContent;
    case "highlight":
      return { type: "highlight", children } as unknown as PhrasingContent;
    case "md_source":
      return {
        type: "rawInline",
        value: phrasing_text(children),
      } as unknown as PhrasingContent;
    case "html_inline":
      return {
        type: "inlineHtml",
        open: mark.attrs["open"] as string,
        close: mark.attrs["close"] as string,
        children,
      } as unknown as PhrasingContent;
    case "link": {
      const href = (mark.attrs["href"] as string) || "";
      if (mark.attrs["link_source"] === "wiki") {
        return {
          type: "wikiLink",
          value: format_wiki_source(href, phrasing_text(children)),
        } as unknown as PhrasingContent;
      }
      return {
        type: "link",
        url: href,
        title: (mark.attrs["title"] as string | null) || null,
        children,
      } as PhrasingContent;
    }
    case "code_inline": {
      const text_value = children
        .filter((c): c is { type: "text"; value: string } => c.type === "text")
        .map((c) => c.value)
        .join("");
      return { type: "inlineCode", value: text_value } as PhrasingContent;
    }
    default:
      return null;
  }
}

function is_inner_html(mark: Mark): boolean {
  return mark.type.name === "html_inline" && mark.attrs["inner"] === true;
}

// inlineCode is an mdast leaf: wrapping any other mark inside it drops that
// mark's node, so code_inline is only chosen once no other mark is left.
function wrappable_marks(marks: readonly Mark[]): readonly Mark[] {
  const outer = marks.filter((mark) => mark.type.name !== "code_inline");
  return outer.length > 0 ? outer : marks;
}

function build_mdast_inline(items: InlineItem[]): PhrasingContent[] {
  if (items.length === 0) return [];
  const result: PhrasingContent[] = [];
  let i = 0;

  while (i < items.length) {
    const item = items[i];
    if (!item) break;
    if (item.marks.length === 0) {
      result.push(convert_leaf(item));
      i++;
      continue;
    }

    let best_mark: Mark | null = null;
    let best_end = i + 1;

    for (const mark of wrappable_marks(item.marks)) {
      let end = i + 1;
      while (
        end < items.length &&
        (items[end]?.marks.some((m) => m.eq(mark)) ?? false)
      ) {
        end++;
      }
      if (
        !best_mark ||
        end > best_end ||
        (end === best_end && is_inner_html(best_mark) && !is_inner_html(mark))
      ) {
        best_mark = mark;
        best_end = end;
      }
    }

    if (!best_mark) {
      result.push(convert_leaf(item));
      i++;
      continue;
    }

    const captured_mark = best_mark;
    const inner: InlineItem[] = items.slice(i, best_end).map((it) => ({
      ...it,
      marks: it.marks.filter((m) => !m.eq(captured_mark)),
    }));

    const children = build_mdast_inline(inner);
    const wrapped = wrap_in_mdast_mark(captured_mark, children);
    if (wrapped) result.push(wrapped);
    else result.push(...children);
    i = best_end;
  }

  return result;
}

// The link plugins put one U+200B right after a converted link so the caret
// can leave the mark; it is editor state, not note content.
const LINK_CARET_SPACER = "\u200B";

function is_link_text(node: PmNode | null): boolean {
  return (
    node !== null &&
    node.isText &&
    node.marks.some((mark) => mark.type.name === "link")
  );
}

function without_link_caret_spacer(text: string, previous: PmNode | null) {
  return is_link_text(previous) && text.startsWith(LINK_CARET_SPACER)
    ? text.slice(LINK_CARET_SPACER.length)
    : text;
}

// Markdown has no hard break at the end of a block: a trailing `\` comes back
// as a literal backslash, so a break with nothing after it is not written.
function drop_trailing_hard_breaks(items: InlineItem[]): InlineItem[] {
  let end = items.length;
  while (end > 0) {
    const last = items[end - 1];
    if (last?.kind !== "node" || last.pm_node.type.name !== "hardbreak") break;
    end--;
  }
  return items.slice(0, end);
}

function collect_inline_items(parent: PmNode): InlineItem[] {
  const items: InlineItem[] = [];
  let previous: PmNode | null = null;
  parent.forEach((child) => {
    if (child.isText) {
      const value = without_link_caret_spacer(child.text || "", previous);
      if (value !== "") items.push({ kind: "text", value, marks: child.marks });
    } else {
      items.push({ kind: "node", pm_node: child, marks: child.marks });
    }
    previous = child;
  });
  return items;
}

function convert_pm_inline(parent: PmNode): PhrasingContent[] {
  return build_mdast_inline(collect_inline_items(parent));
}

function convert_block_inline(block: PmNode): PhrasingContent[] {
  return build_mdast_inline(
    drop_trailing_hard_breaks(collect_inline_items(block)),
  );
}

function trim_trailing_phrasing_whitespace(children: PhrasingContent[]): void {
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (child && child.type === "text" && "value" in child) {
      const trimmed = (child as { value: string }).value.replace(/\s+$/, "");
      if (trimmed.length > 0) {
        (child as { value: string }).value = trimmed;
        return;
      }
      children.splice(i, 1);
    } else {
      return;
    }
  }
}

// A callout/details wrapper reaches this file bare whenever a partial copy has
// been lifted out of its container. Emitting nothing there loses the selected
// text outright, so every wrapper degrades to its content instead.
function convert_bare_block_section(node: PmNode): MdastNode[] | null {
  const blocks = convert_children(node);
  return blocks.length > 0 ? blocks : null;
}

function convert_bare_inline_section(node: PmNode): MdastNode | null {
  const children = convert_pm_inline(node);
  trim_trailing_phrasing_whitespace(children);
  return children.length > 0 ? { type: "paragraph", children } : null;
}

function convert_block_node(node: PmNode): MdastNode | MdastNode[] | null {
  switch (node.type.name) {
    case "paragraph": {
      const children = convert_block_inline(node);
      trim_trailing_phrasing_whitespace(children);
      return {
        type: "paragraph",
        children:
          children.length > 0 ? children : [{ type: "text", value: "" }],
      };
    }

    case "heading": {
      const children = convert_block_inline(node);
      trim_trailing_phrasing_whitespace(children);
      return {
        type: "heading",
        depth: (node.attrs["level"] as number) || 1,
        children,
      };
    }

    case "blockquote": {
      const children = convert_children(node);
      return { type: "blockquote", children };
    }

    case "code_block": {
      const language = (node.attrs["language"] as string) || "";
      const collapsed = Boolean(node.attrs["collapsed"]);
      // Remark only emits fence meta when a language is present, and any
      // info-string on a bare fence re-parses AS the language. So a
      // language-less collapsed block carries the flag in the lang slot;
      // mdast_to_pm decodes it back.
      // ponytail: reserved word "collapsed" as a stand-in lang — a real
      // language literally named "collapsed" would be misread (upgrade path:
      // a custom mdast-util-to-markdown code handler if that ever matters).
      if (!language) {
        return {
          type: "code",
          lang: collapsed ? "collapsed" : null,
          meta: null,
          value: node.textContent,
        };
      }
      const height = node.attrs["height"] as number | null;
      const with_collapsed = set_meta_token(
        (node.attrs["meta"] as string) || "",
        "collapsed",
        collapsed,
      );
      const meta =
        height === null
          ? with_collapsed
          : set_fence_height_token(with_collapsed, height);
      return {
        type: "code",
        lang: language,
        meta: meta || null,
        value: node.textContent,
      };
    }

    case "raw_block": {
      return node.textContent
        ? { type: "html", value: node.textContent }
        : null;
    }

    case "footnote_def": {
      return node.textContent
        ? {
            type: "rawFootnoteDefinition",
            value: node.textContent,
            tight: Boolean(node.attrs["tight"]),
          }
        : null;
    }

    case "comment_block": {
      return node.textContent
        ? { type: "commentBlock", value: node.textContent }
        : null;
    }

    case "hr":
      return { type: "thematicBreak" };

    case "bullet_list": {
      const items = convert_list_items(node);
      return { type: "list", ordered: false, spread: false, children: items };
    }

    case "ordered_list": {
      const items = convert_list_items(node);
      return {
        type: "list",
        ordered: true,
        start: (node.attrs["order"] as number) ?? 1,
        spread: false,
        children: items,
      };
    }

    case "list_item": {
      return convert_list_item(node);
    }

    case "table": {
      if (node.attrs["layout"] === "fixed") {
        return [
          { type: "html", value: format_table_meta_comment("fixed") },
          convert_table(node),
        ];
      }
      return convert_table(node);
    }

    case "frontmatter":
      return { type: "yaml", value: node.textContent };

    case "math_block":
      return {
        type: "math",
        value: (node.attrs["value"] as string) || node.textContent,
      };

    case "details_block": {
      if (node.childCount < 2) return convert_bare_block_section(node);
      const open = (node.attrs["open"] as boolean) || false;
      const attributes = node.attrs["attributes"] as string;
      const summary = node.child(0);
      const content = node.child(1);
      const summary_inline = convert_pm_inline(summary);
      const content_children = convert_children(content);
      return {
        type: "details",
        data: { open, attributes },
        children: [
          { type: "detailsSummary", children: summary_inline },
          { type: "detailsContent", children: content_children },
        ],
      };
    }

    case "details_summary":
    case "callout_title":
      return convert_bare_inline_section(node);

    case "details_content":
    case "callout_body":
      return convert_bare_block_section(node);

    case "callout": {
      if (node.childCount < 2) return convert_bare_block_section(node);
      const callout_type = (node.attrs["callout_type"] as string) || "note";
      const color = (node.attrs["callout_color"] as string | null) ?? null;
      const foldable = (node.attrs["foldable"] as boolean) || false;
      const folded = (node.attrs["folded"] as boolean) || false;
      const title = node.child(0);
      const body = node.child(1);
      const title_text = title.textContent.trim();
      const title_inline = convert_pm_inline(title);
      const body_children = convert_children(body);
      return {
        type: "callout",
        data: {
          callout_type,
          title: title_text,
          color,
          foldable,
          default_folded: folded,
        },
        children: [
          { type: "calloutTitle", children: title_inline },
          { type: "calloutBody", children: body_children },
        ],
      };
    }

    case "excalidraw_embed": {
      const src = (node.attrs["src"] as string) || "";
      const options = format_wiki_embed_options(
        false,
        node.attrs["height"] as number | null,
      );
      return { type: "wikiEmbed", value: `![[${src}${options}]]` };
    }

    case "note_embed": {
      const display_src = (node.attrs["display_src"] as string) || "";
      const options = format_wiki_embed_options(
        Boolean(node.attrs["collapsed"]),
        node.attrs["height"] as number | null,
      );
      return { type: "wikiEmbed", value: `![[${display_src}${options}]]` };
    }

    case "file_embed": {
      const src = (node.attrs["src"] as string) || "";
      const fragment = serialize_embed_fragment(
        node.attrs["page"] as number | null,
        node.attrs["height"] as number,
        node.attrs["params"] as Record<string, string> | undefined,
      );
      return { type: "wikiEmbed", value: `![[${src}${fragment}]]` };
    }

    case "web_embed": {
      return {
        type: "html",
        value: serialize_web_embed({
          src: (node.attrs["src"] as string) || "",
          title: (node.attrs["title"] as string) || "",
          width: (node.attrs["width"] as string) || "",
          height: (node.attrs["height"] as string) || "",
          align: (node.attrs["align"] as string) || "center",
        }),
      };
    }

    case "video": {
      return {
        type: "html",
        value: serialize_video({
          src: (node.attrs["src"] as string) || "",
          poster: (node.attrs["poster"] as string) || "",
          width: (node.attrs["width"] as string) || "",
          height: (node.attrs["height"] as string) || "",
          controls: Boolean(node.attrs["controls"]),
          autoplay: Boolean(node.attrs["autoplay"]),
          loop: Boolean(node.attrs["loop"]),
          muted: Boolean(node.attrs["muted"]),
        }),
      };
    }

    case "image-block":
    case "image": {
      const alt =
        (node.attrs["alt"] as string) ||
        (node.type.name === "image-block"
          ? (node.attrs["caption"] as string) || ""
          : "");
      return {
        type: "paragraph",
        children: [
          {
            type: "image",
            url: (node.attrs["src"] as string) || "",
            alt: join_image_alt_width(alt, node.attrs["width"]),
            title: (node.attrs["title"] as string) || null,
          },
        ],
      };
    }

    default:
      return null;
  }
}

function has_placeholder_paragraph(node: PmNode): boolean {
  const first = node.firstChild;
  return (
    node.childCount > 1 &&
    first?.type.name === "paragraph" &&
    first.childCount === 0
  );
}

function move_embed_onto_task_line(children: MdastNode[]): void {
  const [placeholder, next] = children;
  if (placeholder?.type !== "paragraph" || next?.type !== "wikiEmbed") return;
  placeholder.children = [next];
  children.splice(1, 1);
}

function convert_list_item(node: PmNode): MdastNode {
  const checked = node.attrs["checked"] as boolean | null;
  const task_status = node.attrs["task_status"] as string | null;
  const is_doing = task_status === "doing";
  const is_task = checked !== null || task_status !== null;
  const children = convert_children(node);
  if (has_placeholder_paragraph(node)) {
    if (is_task) move_embed_onto_task_line(children);
    else children.shift();
  }

  if (is_doing) {
    const para = children[0];
    if (para && para.type === "paragraph" && Array.isArray(para.children)) {
      para.children.unshift({ type: "doingCheckbox" } as MdastNode);
    }
    return { type: "listItem", spread: false, children };
  }

  return {
    type: "listItem",
    checked: is_task ? (checked === true ? true : false) : undefined,
    spread: false,
    children,
  };
}

function convert_list_items(node: PmNode): MdastNode[] {
  const items: MdastNode[] = [];
  node.forEach((child) => {
    const item = convert_list_item(child);
    items.push(item);
  });
  return items;
}

export function create_cell_line_break(): PmNode {
  return schema.nodes.raw_inline.create({ value: "<br>" });
}

function with_cell_line_break(item: InlineItem): InlineItem {
  return item.kind === "node" && item.pm_node.type.name === "hardbreak"
    ? { ...item, pm_node: create_cell_line_break() }
    : item;
}

// A table row is one line of Markdown, so each line ending in a cell is `<br>`.
function convert_table_cell(cell: PmNode): PhrasingContent[] {
  const items: InlineItem[] = [];
  cell.forEach((paragraph, _offset, index) => {
    if (index > 0) {
      items.push({
        kind: "node",
        pm_node: create_cell_line_break(),
        marks: [],
      });
    }
    const line = drop_trailing_hard_breaks(collect_inline_items(paragraph));
    items.push(...line.map(with_cell_line_break));
  });
  return build_mdast_inline(items);
}

function convert_table(node: PmNode): MdastNode {
  const rows: MdastNode[] = [];
  const align: Array<string | null> = [];

  node.forEach((row_node, _offset, row_index) => {
    const cells: MdastNode[] = [];

    row_node.forEach((cell_node, _off, _col_index) => {
      if (row_index === 0) {
        const cell_align = (cell_node.attrs["alignment"] as string) || "left";
        if (cell_align === "left") {
          align.push(null);
        } else {
          align.push(cell_align);
        }
      }

      const cell_inline = convert_table_cell(cell_node);
      cells.push({
        type: "tableCell",
        children:
          cell_inline.length > 0 ? cell_inline : [{ type: "text", value: "" }],
      });
    });

    rows.push({ type: "tableRow", children: cells });
  });

  return { type: "table", align, children: rows };
}

function convert_children(node: PmNode): MdastNode[] {
  const result: MdastNode[] = [];
  node.forEach((child) => {
    const converted = convert_block_node(child);
    if (converted)
      result.push(...(Array.isArray(converted) ? converted : [converted]));
  });
  return result;
}

export function pm_to_mdast(doc: PmNode): Root {
  const children: MdastNode[] = [];
  doc.forEach((child) => {
    const node = convert_block_node(child);
    if (node) children.push(...(Array.isArray(node) ? node : [node]));
  });
  const last_pm = doc.lastChild;
  if (
    last_pm &&
    last_pm.type.name === "paragraph" &&
    last_pm.content.size === 0 &&
    children.length > 0
  ) {
    children.pop();
  }
  return { type: "root", children: children as RootContent[] };
}
