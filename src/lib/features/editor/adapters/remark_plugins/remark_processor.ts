import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import type { Options as StringifyOptions } from "remark-stringify";
import type { Info, State } from "mdast-util-to-markdown";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import remarkFrontmatter from "remark-frontmatter";
import { remark_highlight, highlight_to_markdown } from "./remark_highlight";
import { remark_details, details_to_markdown } from "./remark_details";
import { remark_callout, callout_to_markdown } from "./remark_callout";
import { remark_table_meta } from "./remark_table_meta";
import { remark_wiki_embed } from "./remark_wiki_embed";
import { remark_html_embed } from "./remark_html_embed";
import { remark_task_doing } from "./remark_task_doing";
import { remark_comments } from "./remark_comments";
import {
  remark_inline_html,
  inline_html_to_markdown,
} from "./remark_inline_html";
import { safe_text } from "./text_escape";
import { html_block_kind } from "$lib/features/editor/domain/html_block_kind";

type StringifyState = {
  enter: (s: string) => () => void;
  containerPhrasing: (n: unknown, i: unknown) => string;
  containerFlow: (n: unknown, i: unknown) => string;
  stack: string[];
};

type TableNode = {
  align: Array<string | null>;
  children: Array<{ children: Array<{ children: unknown[] }> }>;
};

function table_handler(
  node: TableNode,
  _parent: unknown,
  state: StringifyState,
  info: unknown,
): string {
  const rows = node.children;
  const align = node.align || [];

  const row_strings = rows.map((row) => {
    const cells = row.children.map((cell) => {
      const exit = state.enter("tableCell");
      const val = state.containerPhrasing(cell, info);
      exit();
      return val;
    });
    return `| ${cells.join(" | ")} |`;
  });

  const sep_cells = (rows[0]?.children || []).map((_cell, ci) => {
    const a = align[ci];
    if (a === "center") return ":---:";
    if (a === "right") return "---:";
    if (a === "left") return ":---";
    return "---";
  });
  const sep = `| ${sep_cells.join(" | ")} |`;

  const parts = [row_strings[0] ?? "", sep];
  for (let i = 1; i < row_strings.length; i++) {
    parts.push(row_strings[i] ?? "");
  }
  return parts.join("\n");
}

function raw_value_handler(node: { value: string }): string {
  return node.value;
}

function wiki_link_handler(
  node: { value: string },
  _parent: unknown,
  state: StringifyState,
): string {
  return state.stack.includes("tableCell")
    ? node.value.replaceAll("|", "\\|")
    : node.value;
}

type JoinNode = { type: string; tight?: boolean; value?: string };

function join_tight_footnote_definitions(
  left: JoinNode,
  right: JoinNode,
): number | undefined {
  const both_definitions =
    left.type === "rawFootnoteDefinition" &&
    right.type === "rawFootnoteDefinition";
  return both_definitions && left.tight ? 0 : undefined;
}

const LINK_DEFINITION_RE = /^\[(?:\\.|[^\\\]])+\]:/;
const DETAILS_BOUNDARY_RE = /^<\/?details[\s>]/i;

function is_link_definition(raw: string): boolean {
  return LINK_DEFINITION_RE.test(raw);
}

function opens_or_closes_details(html: string): boolean {
  return DETAILS_BOUNDARY_RE.test(html);
}

function is_paragraph_like(node: JoinNode): boolean {
  return node.type === "paragraph" || node.type === "wikiEmbed";
}

function needs_blank_line_after_paragraph_like(right: JoinNode): boolean {
  if (right.type === "wikiEmbed" || right.type === "thematicBreak") return true;
  if (right.type !== "html") return false;
  const raw = right.value ?? "";
  if (is_link_definition(raw)) return true;
  return opens_or_closes_details(raw) || html_block_kind(raw) === "other";
}

function needs_blank_line_before_paragraph(left: JoinNode): boolean {
  if (left.type === "wikiEmbed") return true;
  if (left.type !== "html") return false;
  const raw = left.value ?? "";
  return !is_link_definition(raw) && html_block_kind(raw) !== "own_end";
}

function join_list_item_blocks(
  left: JoinNode,
  right: JoinNode,
  parent: JoinNode,
): number | undefined {
  if (parent.type !== "listItem") return undefined;
  const paragraph_like_then_block =
    is_paragraph_like(left) && needs_blank_line_after_paragraph_like(right);
  const block_then_paragraph =
    right.type === "paragraph" && needs_blank_line_before_paragraph(left);
  return paragraph_like_then_block || block_then_paragraph ? 1 : undefined;
}

const stringify_options: StringifyOptions = {
  bullet: "-",
  emphasis: "*",
  rule: "-",
  listItemIndent: "one",
  join: [
    join_tight_footnote_definitions,
    join_list_item_blocks,
  ] as unknown as StringifyOptions["join"],
  handlers: {
    ...highlight_to_markdown,
    ...details_to_markdown,
    ...callout_to_markdown,
    ...inline_html_to_markdown,
    table: table_handler,
    wikiEmbed: raw_value_handler,
    wikiLink: wiki_link_handler,
    rawFootnoteDefinition: raw_value_handler,
    commentBlock: raw_value_handler,
    rawInline: raw_value_handler,
    doingCheckbox: () => "[-] ",
    text: (
      node: { value?: string; data?: { defined?: Set<string> } },
      _parent: unknown,
      state: State,
      info: Info,
    ) => safe_text(state, node.value ?? "", info, node.data?.defined),
  } as unknown as StringifyOptions["handlers"],
};

export const parse_processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remark_task_doing)
  .use(remarkMath)
  .use(remarkFrontmatter, ["yaml"])
  // First of the custom transforms: it slices the source by node offsets, and
  // the block transformers below build nodes without positions.
  .use(remark_comments)
  .use(remark_details)
  .use(remark_callout)
  // After the block transformers: a self-contained `<details>` body is still a
  // raw `html` node until remark_details splits it, and highlight only rewrites
  // `text` nodes.
  .use(remark_highlight)
  .use(remark_table_meta)
  .use(remark_wiki_embed)
  .use(remark_html_embed)
  .use(remark_inline_html);

export const fallback_parse_processor = unified()
  .use(remarkParse)
  .use(remarkGfm)
  .use(remarkFrontmatter, ["yaml"]);

export const stringify_processor = unified()
  .use(remarkStringify, stringify_options)
  .use(remarkGfm)
  .use(remarkMath)
  .use(remarkFrontmatter, ["yaml"]);
