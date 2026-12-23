import { Schema } from "prosemirror-model";
import type { NodeSpec, MarkSpec, DOMOutputSpec } from "prosemirror-model";
import {
  is_inline_html_break,
  sanitize_inline_html_open_tag,
} from "$lib/shared/html";
import {
  canonical_callout_type,
  sanitize_callout_color,
} from "$lib/features/editor/domain/callout";
import { is_web_embed_src } from "./html_embed";

const doc: NodeSpec = {
  content: "block+",
};

const paragraph: NodeSpec = {
  content: "inline*",
  group: "block",
  parseDOM: [{ tag: "p" }],
  toDOM() {
    return ["p", 0];
  },
};

const raw_block: NodeSpec = {
  content: "text*",
  group: "block",
  marks: "",
  code: true,
  defining: true,
  parseDOM: [
    {
      tag: "pre[data-type='raw_block']",
      preserveWhitespace: "full" as const,
    },
  ],
  toDOM() {
    return ["pre", { "data-type": "raw_block" }, ["code", 0]];
  },
};

const EMPTY_LINK_SOURCE_RE = /^\[\]\(/;

const raw_inline: NodeSpec = {
  inline: true,
  group: "inline",
  selectable: true,
  atom: true,
  attrs: {
    value: { default: "" },
  },
  parseDOM: [
    {
      tag: "[data-type='raw_inline']",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return { value: dom.getAttribute("data-value") || "" };
      },
    },
  ],
  toDOM(node) {
    const value = (node.attrs["value"] as string) || "";
    const attrs = {
      "data-type": "raw_inline",
      "data-value": value,
      ...(EMPTY_LINK_SOURCE_RE.test(value) ? { "data-empty-link": "" } : {}),
    };
    if (is_inline_html_break(value)) return ["br", attrs];
    return ["span", attrs, value];
  },
};

const footnote_ref: NodeSpec = {
  inline: true,
  group: "inline",
  selectable: true,
  atom: true,
  attrs: {
    label: { default: "" },
    raw: { default: "" },
  },
  parseDOM: [
    {
      tag: "span[data-type='footnote_ref']",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          label: dom.getAttribute("data-label") || "",
          raw: dom.getAttribute("data-raw") || "",
        };
      },
    },
  ],
  toDOM(node) {
    const label = (node.attrs["label"] as string) || "";
    const raw = (node.attrs["raw"] as string) || "";
    return [
      "span",
      {
        "data-type": "footnote_ref",
        "data-label": label,
        "data-raw": raw,
        class: "footnote-ref",
      },
      raw,
    ];
  },
};

const footnote_def: NodeSpec = {
  content: "text*",
  group: "block",
  marks: "",
  code: true,
  defining: true,
  attrs: {
    tight: { default: false },
  },
  parseDOM: [
    {
      tag: "div[data-type='footnote_def']",
      preserveWhitespace: "full" as const,
    },
  ],
  toDOM() {
    return ["div", { "data-type": "footnote_def", class: "footnote-def" }, 0];
  },
};

const comment_block: NodeSpec = {
  content: "text*",
  group: "block",
  marks: "",
  code: true,
  defining: true,
  parseDOM: [
    {
      tag: "div[data-type='comment_block']",
      preserveWhitespace: "full" as const,
    },
  ],
  toDOM() {
    return ["div", { "data-type": "comment_block", class: "comment-block" }, 0];
  },
};

const heading: NodeSpec = {
  attrs: {
    id: { default: "" },
    level: { default: 1 },
  },
  content: "inline*",
  group: "block",
  defining: true,
  parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({
    tag: `h${String(level)}`,
    getAttrs(dom) {
      if (!(dom instanceof HTMLElement)) return false;
      return { level, id: dom.getAttribute("id") || "" };
    },
  })),
  toDOM(node) {
    const attrs: Record<string, string> = {};
    if (node.attrs["id"]) attrs["id"] = node.attrs["id"] as string;
    return [`h${String(node.attrs["level"])}`, attrs, 0];
  },
};

const blockquote: NodeSpec = {
  content: "block+",
  group: "block",
  defining: true,
  parseDOM: [{ tag: "blockquote" }],
  toDOM() {
    return ["blockquote", 0];
  },
};

const code_block: NodeSpec = {
  content: "text*",
  group: "block",
  marks: "",
  defining: true,
  code: true,
  attrs: {
    language: { default: "" },
    meta: { default: "" },
    height: { default: null },
    collapsed: { default: false },
  },
  parseDOM: [
    {
      tag: "pre",
      preserveWhitespace: "full" as const,
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          language: dom.dataset["language"] || "",
          meta: dom.dataset["meta"] || "",
        };
      },
    },
  ],
  toDOM(node) {
    return [
      "pre",
      {
        "data-language": (node.attrs["language"] as string) || undefined,
        "data-meta": (node.attrs["meta"] as string) || undefined,
      },
      ["code", 0],
    ];
  },
};

const horizontal_rule: NodeSpec = {
  group: "block",
  parseDOM: [{ tag: "hr" }],
  toDOM() {
    return ["hr"];
  },
};

const bullet_list: NodeSpec = {
  content: "list_item+",
  group: "block",
  parseDOM: [{ tag: "ul" }],
  toDOM() {
    return ["ul", 0];
  },
};

const ordered_list: NodeSpec = {
  content: "list_item+",
  group: "block",
  attrs: {
    order: { default: 1 },
  },
  parseDOM: [
    {
      tag: "ol",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          order: dom.hasAttribute("start")
            ? +(dom.getAttribute("start") || 1)
            : 1,
        };
      },
    },
  ],
  toDOM(node) {
    return (node.attrs["order"] as number) === 1
      ? ["ol", 0]
      : ["ol", { start: node.attrs["order"] as number }, 0];
  },
};

const list_item: NodeSpec = {
  content: "paragraph block*",
  group: "listItem",
  defining: true,
  attrs: {
    label: { default: "•" },
    listType: { default: "bullet" },
    spread: { default: "true" },
    checked: { default: null },
    task_status: { default: null },
  },
  parseDOM: [
    {
      tag: 'li[data-item-type="task"]',
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          label: dom.dataset["label"],
          listType: dom.dataset["listType"],
          spread: dom.dataset["spread"],
          checked: dom.dataset["checked"]
            ? dom.dataset["checked"] === "true"
            : null,
          task_status: dom.dataset["taskStatus"] ?? null,
        };
      },
    },
    {
      tag: "li",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          label: dom.dataset["label"] || "•",
          listType: dom.dataset["listType"] || "bullet",
          spread: dom.dataset["spread"] || "true",
        };
      },
    },
  ],
  toDOM(node) {
    if (node.attrs["checked"] != null || node.attrs["task_status"] != null) {
      return [
        "li",
        {
          "data-item-type": "task",
          "data-label": node.attrs["label"] as string,
          "data-list-type": node.attrs["listType"] as string,
          "data-spread": node.attrs["spread"] as string,
          "data-checked": String(node.attrs["checked"]),
          ...(node.attrs["task_status"]
            ? { "data-task-status": node.attrs["task_status"] as string }
            : {}),
        },
        0,
      ];
    }
    return [
      "li",
      {
        "data-label": node.attrs["label"] as string,
        "data-list-type": node.attrs["listType"] as string,
        "data-spread": node.attrs["spread"] as string,
      },
      0,
    ];
  },
};

const excalidraw_embed: NodeSpec = {
  group: "block",
  selectable: true,
  draggable: true,
  atom: true,
  marks: "",
  attrs: {
    src: { default: "" },
    height: { default: null },
  },
  parseDOM: [
    {
      tag: 'div[data-type="excalidraw-embed"]',
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          src: dom.getAttribute("data-src") ?? "",
          height: Number(dom.getAttribute("data-height")) || null,
        };
      },
    },
  ],
  toDOM(node) {
    return [
      "div",
      {
        "data-type": "excalidraw-embed",
        "data-src": node.attrs["src"] as string,
        "data-height": node.attrs["height"] as number | null,
      },
    ];
  },
};

const image_block: NodeSpec = {
  group: "block",
  selectable: true,
  draggable: true,
  marks: "",
  atom: true,
  defining: true,
  isolating: true,
  attrs: {
    src: { default: "" },
    caption: { default: "" },
    alt: { default: "" },
    title: { default: "" },
    ratio: { default: 1 },
    width: { default: "" },
  },
  parseDOM: [
    {
      tag: 'img[data-type="image-block"]',
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          src: dom.getAttribute("src") ?? "",
          caption: dom.getAttribute("caption") ?? "",
          alt: dom.getAttribute("alt") ?? "",
          title: dom.getAttribute("title") ?? "",
          ratio: Number(dom.getAttribute("ratio") ?? 1),
          width: dom.getAttribute("data-width") ?? "",
        };
      },
    },
  ],
  toDOM(node) {
    return [
      "img",
      {
        "data-type": "image-block",
        src: String(node.attrs["src"] ?? ""),
        caption: String(node.attrs["caption"] ?? ""),
        alt: String(node.attrs["alt"] ?? ""),
        title: String(node.attrs["title"] ?? ""),
        ratio: String(node.attrs["ratio"] ?? 1),
        "data-width": String(node.attrs["width"] ?? ""),
      },
    ];
  },
};

const image: NodeSpec = {
  inline: true,
  group: "inline",
  selectable: true,
  draggable: true,
  marks: "link",
  atom: true,
  defining: true,
  isolating: true,
  attrs: {
    src: { default: "" },
    alt: { default: "" },
    title: { default: "" },
    width: { default: "" },
  },
  parseDOM: [
    {
      tag: "img[src]",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          src: dom.getAttribute("src") || "",
          alt: dom.getAttribute("alt") || "",
          title: dom.getAttribute("title") || dom.getAttribute("alt") || "",
          width: dom.getAttribute("data-width") ?? "",
        };
      },
    },
  ],
  toDOM(node) {
    const width = (node.attrs["width"] as string) || "";
    return [
      "img",
      {
        src: node.attrs["src"] as string,
        alt: node.attrs["alt"] as string,
        title: node.attrs["title"] as string,
        ...(width ? { "data-width": width } : {}),
      },
    ];
  },
};

const hardbreak: NodeSpec = {
  inline: true,
  group: "inline",
  selectable: false,
  parseDOM: [{ tag: "br" }],
  toDOM() {
    return ["br"];
  },
  leafText() {
    return "\n";
  },
};

const details_block: NodeSpec = {
  group: "block",
  content: "details_summary details_content",
  defining: true,
  attrs: {
    open: { default: false },
    attributes: { default: "" },
  },
  parseDOM: [
    {
      tag: "details",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return { open: dom.hasAttribute("open") };
      },
    },
  ],
  toDOM(node) {
    return [
      "details",
      {
        ...(node.attrs["open"] ? { open: "" } : {}),
        class: "details-block",
      },
      0,
    ];
  },
};

const details_summary: NodeSpec = {
  content: "inline*",
  defining: true,
  parseDOM: [{ tag: "summary" }],
  toDOM() {
    return ["summary", { class: "details-block__summary" }, 0];
  },
};

const details_content: NodeSpec = {
  content: "block+",
  defining: true,
  parseDOM: [{ tag: "div[data-details-content]" }],
  toDOM() {
    return [
      "div",
      { "data-details-content": "", class: "details-block__content" },
      0,
    ];
  },
};

const callout: NodeSpec = {
  group: "block",
  content: "callout_title callout_body",
  defining: true,
  attrs: {
    callout_type: { default: "note" },
    callout_color: { default: null },
    foldable: { default: false },
    default_folded: { default: false },
    folded: { default: false },
  },
  parseDOM: [
    {
      tag: "div[data-callout]",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          callout_type: dom.dataset["calloutType"] || "note",
          callout_color: dom.dataset["calloutColor"] ?? null,
          foldable: dom.dataset["foldable"] === "true",
          default_folded: dom.dataset["defaultFolded"] === "true",
          folded: dom.dataset["folded"] === "true",
        };
      },
    },
  ],
  toDOM(node) {
    const callout_type = node.attrs["callout_type"] as string;
    const metadata = node.attrs["callout_color"] as string | null;
    const color = sanitize_callout_color(metadata);
    const attrs: Record<string, string> = {
      "data-callout": "",
      "data-callout-type": callout_type,
      "data-foldable": String(node.attrs["foldable"]),
      "data-default-folded": String(node.attrs["default_folded"]),
      "data-folded": String(node.attrs["folded"]),
      class: `callout-block callout-block--${canonical_callout_type(callout_type)}`,
    };
    if (metadata !== null) attrs["data-callout-color"] = metadata;
    if (color) attrs["style"] = `--callout-color: ${color}`;
    return ["div", attrs, 0];
  },
};

const callout_title: NodeSpec = {
  content: "inline*",
  defining: true,
  parseDOM: [{ tag: "div[data-callout-title]" }],
  toDOM() {
    return [
      "div",
      { "data-callout-title": "", class: "callout-block__title" },
      0,
    ];
  },
};

const callout_body: NodeSpec = {
  content: "block+",
  defining: true,
  parseDOM: [{ tag: "div[data-callout-body]" }],
  toDOM() {
    return [
      "div",
      { "data-callout-body": "", class: "callout-block__body" },
      0,
    ];
  },
};

const note_embed: NodeSpec = {
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  marks: "",
  attrs: {
    src: { default: "" },
    fragment: { default: null },
    display_src: { default: "" },
    collapsed: { default: false },
    height: { default: null },
  },
  parseDOM: [
    {
      tag: 'div[data-type="note-embed"]',
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          src: dom.getAttribute("data-src") ?? "",
          fragment: dom.getAttribute("data-fragment") || null,
          display_src: dom.getAttribute("data-display-src") ?? "",
          height: Number(dom.getAttribute("data-height")) || null,
        };
      },
    },
  ],
  toDOM(node) {
    return [
      "div",
      {
        "data-type": "note-embed",
        "data-src": node.attrs["src"] as string,
        ...(node.attrs["fragment"]
          ? { "data-fragment": node.attrs["fragment"] as string }
          : {}),
        "data-display-src": node.attrs["display_src"] as string,
        "data-height": node.attrs["height"] as number | null,
      },
    ];
  },
};

const file_embed: NodeSpec = {
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  marks: "",
  attrs: {
    src: { default: "" },
    page: { default: null },
    height: { default: 400 },
    file_type: { default: "" },
    collapsed: { default: false },
    params: { default: {} },
  },
  parseDOM: [
    {
      tag: 'div[data-type="file-embed"]',
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        let params: Record<string, string> = {};
        const params_raw = dom.getAttribute("data-params");
        if (params_raw) {
          try {
            const parsed = JSON.parse(params_raw) as unknown;
            if (
              parsed &&
              typeof parsed === "object" &&
              !Array.isArray(parsed)
            ) {
              params = Object.fromEntries(
                Object.entries(parsed as Record<string, unknown>).filter(
                  ([, v]) => typeof v === "string",
                ) as Array<[string, string]>,
              );
            }
          } catch {
            // ignore — treat as empty
          }
        }
        return {
          src: dom.getAttribute("data-src") ?? "",
          page: dom.getAttribute("data-page")
            ? Number(dom.getAttribute("data-page"))
            : null,
          height: Number(dom.getAttribute("data-height") || 400),
          file_type: dom.getAttribute("data-file-type") ?? "",
          params,
        };
      },
    },
  ],
  toDOM(node) {
    const params = node.attrs["params"] as Record<string, string> | undefined;
    const has_params = params && Object.keys(params).length > 0;
    return [
      "div",
      {
        "data-type": "file-embed",
        "data-src": node.attrs["src"] as string,
        ...(node.attrs["page"] != null
          ? { "data-page": String(node.attrs["page"]) }
          : {}),
        "data-height": String(node.attrs["height"]),
        "data-file-type": node.attrs["file_type"] as string,
        ...(has_params ? { "data-params": JSON.stringify(params) } : {}),
      },
    ];
  },
};

const web_embed: NodeSpec = {
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  marks: "",
  attrs: {
    src: { default: "" },
    title: { default: "" },
    width: { default: "" },
    height: { default: "" },
    align: { default: "center" },
  },
  parseDOM: [
    {
      tag: "iframe[src]",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        const src = dom.getAttribute("src") ?? "";
        if (!is_web_embed_src(src)) return false;
        return {
          src,
          title: dom.getAttribute("title") ?? "",
          width: dom.getAttribute("width") ?? "",
          height: dom.getAttribute("height") ?? "",
          align: dom.getAttribute("data-align") ?? "center",
        };
      },
    },
  ],
  toDOM(node) {
    const align = node.attrs["align"] as string;
    const attrs: Record<string, string> = {
      src: node.attrs["src"] as string,
      sandbox:
        "allow-scripts allow-same-origin allow-popups allow-forms allow-presentation",
      loading: "lazy",
      referrerpolicy: "strict-origin-when-cross-origin",
    };
    if (node.attrs["title"]) attrs["title"] = node.attrs["title"] as string;
    if (node.attrs["width"]) attrs["width"] = node.attrs["width"] as string;
    if (node.attrs["height"]) attrs["height"] = node.attrs["height"] as string;
    if (align && align !== "center") attrs["data-align"] = align;
    return ["iframe", attrs];
  },
};

const video: NodeSpec = {
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  marks: "",
  attrs: {
    src: { default: "" },
    poster: { default: "" },
    width: { default: "" },
    height: { default: "" },
    controls: { default: true },
    autoplay: { default: false },
    loop: { default: false },
    muted: { default: false },
  },
  parseDOM: [
    {
      tag: "video[src]",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          src: dom.getAttribute("src") ?? "",
          poster: dom.getAttribute("poster") ?? "",
          width: dom.getAttribute("width") ?? "",
          height: dom.getAttribute("height") ?? "",
          controls: dom.hasAttribute("controls"),
          autoplay: dom.hasAttribute("autoplay"),
          loop: dom.hasAttribute("loop"),
          muted: dom.hasAttribute("muted"),
        };
      },
    },
  ],
  toDOM(node) {
    const attrs: Record<string, string> = {
      src: node.attrs["src"] as string,
    };
    if (node.attrs["poster"]) attrs["poster"] = node.attrs["poster"] as string;
    if (node.attrs["width"]) attrs["width"] = node.attrs["width"] as string;
    if (node.attrs["height"]) attrs["height"] = node.attrs["height"] as string;
    if (node.attrs["controls"]) attrs["controls"] = "";
    if (node.attrs["autoplay"]) attrs["autoplay"] = "";
    if (node.attrs["loop"]) attrs["loop"] = "";
    if (node.attrs["muted"]) attrs["muted"] = "";
    return ["video", attrs];
  },
};

const frontmatter: NodeSpec = {
  group: "block",
  content: "text*",
  code: true,
  defining: true,
  isolating: true,
  selectable: false,
  attrs: {},
  parseDOM: [
    {
      tag: "div[data-type='frontmatter']",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {};
      },
    },
  ],
  toDOM() {
    return [
      "div",
      {
        "data-type": "frontmatter",
        class: "frontmatter-hidden",
        style: "display:none",
      },
      0,
    ];
  },
};

const math_inline: NodeSpec = {
  group: "inline",
  content: "text*",
  inline: true,
  atom: true,
  marks: "",
  parseDOM: [
    {
      tag: "span[data-type='math_inline']",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {};
      },
    },
  ],
  toDOM() {
    return ["span", { "data-type": "math_inline" }, 0];
  },
};

const math_block: NodeSpec = {
  content: "text*",
  group: "block",
  marks: "",
  defining: true,
  atom: true,
  isolating: true,
  attrs: { value: { default: "" } },
  parseDOM: [
    {
      tag: "div[data-type='math_block']",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return { value: dom.dataset["value"] ?? "" };
      },
    },
  ],
  toDOM(node) {
    return [
      "div",
      {
        "data-type": "math_block",
        "data-value": node.attrs["value"] as string,
      },
      0,
    ];
  },
};

const table: NodeSpec = {
  content: "table_row+",
  group: "block",
  tableRole: "table",
  isolating: true,
  attrs: {
    layout: { default: "auto" },
  },
  parseDOM: [
    {
      tag: "table",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          layout: dom.classList.contains("table-fixed-layout")
            ? "fixed"
            : "auto",
        };
      },
    },
  ],
  toDOM(node) {
    const layout = node.attrs["layout"] as string;
    const cls = layout === "fixed" ? "table-fixed-layout" : "table-auto-layout";
    return ["table", { class: cls }, ["tbody", 0]];
  },
};

const table_row: NodeSpec = {
  content: "(table_header | table_cell)*",
  tableRole: "row",
  parseDOM: [{ tag: "tr" }],
  toDOM() {
    return ["tr", 0];
  },
};

const table_header: NodeSpec = {
  content: "paragraph+",
  tableRole: "header_cell",
  attrs: {
    alignment: { default: "left" },
    colspan: { default: 1 },
    rowspan: { default: 1 },
    colwidth: { default: null },
  },
  isolating: true,
  parseDOM: [
    {
      tag: "th",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          alignment: dom.style.textAlign || "left",
          colspan: Number(dom.getAttribute("colspan") || 1),
          rowspan: Number(dom.getAttribute("rowspan") || 1),
          colwidth: null,
        };
      },
    },
  ],
  toDOM(node) {
    return [
      "th",
      { style: `text-align: ${(node.attrs["alignment"] as string) || "left"}` },
      0,
    ];
  },
};

const table_cell: NodeSpec = {
  content: "paragraph+",
  tableRole: "cell",
  attrs: {
    alignment: { default: "left" },
    colspan: { default: 1 },
    rowspan: { default: 1 },
    colwidth: { default: null },
  },
  isolating: true,
  parseDOM: [
    {
      tag: "td",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          alignment: dom.style.textAlign || "left",
          colspan: Number(dom.getAttribute("colspan") || 1),
          rowspan: Number(dom.getAttribute("rowspan") || 1),
          colwidth: null,
        };
      },
    },
  ],
  toDOM(node) {
    return [
      "td",
      { style: `text-align: ${(node.attrs["alignment"] as string) || "left"}` },
      0,
    ];
  },
};

const strong: MarkSpec = {
  parseDOM: [
    {
      tag: "b",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return dom.style.fontWeight !== "normal" && null;
      },
    },
    { tag: "strong" },
    {
      style: "font-weight",
      getAttrs(value) {
        if (typeof value !== "string") return false;
        return /^(bold(er)?|[5-9]\d{2,})$/.test(value) && null;
      },
    },
  ],
  toDOM() {
    return ["strong", 0];
  },
};

const em: MarkSpec = {
  parseDOM: [
    { tag: "i" },
    { tag: "em" },
    {
      style: "font-style",
      getAttrs(value) {
        if (typeof value !== "string") return false;
        return value === "italic" && null;
      },
    },
  ],
  toDOM() {
    return ["em", 0];
  },
};

const code_inline: MarkSpec = {
  priority: 100,
  code: true,
  parseDOM: [{ tag: "code" }],
  toDOM() {
    return ["code", 0];
  },
};

const link: MarkSpec = {
  attrs: {
    href: { default: "" },
    title: { default: null },
    link_source: { default: null },
  },
  inclusive: false,
  parseDOM: [
    {
      tag: "a[href]",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          href: dom.getAttribute("href"),
          title: dom.getAttribute("title"),
          link_source: dom.getAttribute("data-link-source"),
        };
      },
    },
  ],
  toDOM(mark) {
    const attrs: Record<string, string> = {
      href: String(mark.attrs["href"] ?? ""),
    };
    if (typeof mark.attrs["title"] === "string") {
      attrs["title"] = mark.attrs["title"];
    }
    if (typeof mark.attrs["link_source"] === "string") {
      attrs["data-link-source"] = mark.attrs["link_source"];
    }
    return ["a", attrs, 0] as const;
  },
};

const strikethrough: MarkSpec = {
  parseDOM: [
    { tag: "del" },
    { tag: "s" },
    {
      style: "text-decoration",
      getAttrs(value) {
        if (typeof value !== "string") return false;
        return value === "line-through" && null;
      },
    },
  ],
  toDOM() {
    return ["del", 0];
  },
};

const highlight: MarkSpec = {
  parseDOM: [{ tag: "mark" }],
  toDOM() {
    return ["mark", 0];
  },
};

const html_inline: MarkSpec = {
  attrs: {
    open: { default: "" },
    close: { default: "" },
    inner: { default: false },
    key: { default: 0 },
  },
  excludes: "",
  inclusive: false,
  parseDOM: [
    {
      tag: "[data-html-open]",
      getAttrs(dom) {
        if (!(dom instanceof HTMLElement)) return false;
        return {
          open: dom.getAttribute("data-html-open") ?? "",
          close: dom.getAttribute("data-html-close") ?? "",
          inner: dom.hasAttribute("data-html-inner"),
          key: Number(dom.getAttribute("data-html-key") ?? 0),
        };
      },
    },
  ],
  toDOM(mark): DOMOutputSpec {
    const open = String(mark.attrs["open"]);
    const element = sanitize_inline_html_open_tag(open);
    const attrs: Record<string, string> = {
      ...element?.attrs,
      "data-html-open": open,
      "data-html-close": String(mark.attrs["close"]),
      "data-html-key": String(mark.attrs["key"]),
    };
    if (mark.attrs["inner"] === true) attrs["data-html-inner"] = "";
    return [element?.name ?? "span", attrs, 0];
  },
};

// Literal Markdown standing in for a formatted run while the caret is on it.
// The serializer emits its text verbatim, so the note's bytes do not change.
const md_source: MarkSpec = {
  excludes: "md_source strong em code_inline strikethrough highlight",
  inclusive: false,
  toDOM() {
    return ["span", { class: "md-source" }, 0];
  },
};

const ai_generated: MarkSpec = {
  inclusive: true,
  parseDOM: [{ tag: "span[data-ai-generated]" }],
  toDOM() {
    return ["span", { "data-ai-generated": "", class: "ai-generated" }, 0];
  },
};

export const schema = new Schema({
  nodes: {
    doc,
    text: { group: "inline" },
    paragraph,
    raw_block,
    raw_inline,
    footnote_ref,
    footnote_def,
    comment_block,
    heading,
    blockquote,
    code_block,
    hr: horizontal_rule,
    bullet_list,
    ordered_list,
    list_item,
    details_block,
    details_summary,
    details_content,
    callout,
    callout_title,
    callout_body,
    excalidraw_embed,
    note_embed,
    file_embed,
    web_embed,
    video,
    "image-block": image_block,
    image,
    hardbreak,
    frontmatter,
    math_inline,
    math_block,
    table,
    table_row,
    table_header,
    table_cell,
  },
  marks: {
    html_inline,
    strong,
    em,
    code_inline,
    link,
    strikethrough,
    highlight,
    ai_generated,
    md_source,
  },
});
