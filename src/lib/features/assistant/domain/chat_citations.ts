import MarkdownIt from "markdown-it";
import type StateBlock from "markdown-it/lib/rules_block/state_block.mjs";
import type StateCore from "markdown-it/lib/rules_core/state_core.mjs";
import type Token from "markdown-it/lib/token.mjs";
import type { AssistantCitation } from "$lib/features/assistant/types/session";

type CitationMap = Map<number, AssistantCitation>;
type CitationEnv = { citations: CitationMap };

const RANGE = String.raw`\d+(?:\s*[-\u2013]\s*\d+)?`;
const GROUP = String.raw`${RANGE}(?:\s*,\s*${RANGE})*`;
const CITATION_MARKER = new RegExp(String.raw`\[(${GROUP})\]`, "g");
const CITATION_DEFINITION = new RegExp(String.raw`^\[\s*(${GROUP})\s*\]:`);
const CODE_SPAN = "(?<!`)(`+)(?!`)[\\s\\S]*?(?<!`)\\1(?!`)";
const CODE_OR_MARKER = new RegExp(
  String.raw`${CODE_SPAN}|\s*\[(${GROUP})\](?!\()`,
  "g",
);
const MAX_RANGE_SPAN = 100;

export const CITATION_TOKEN = "citation";

function group_indices(group: string): number[] {
  const indices: number[] = [];
  for (const range of group.split(",")) {
    const [start = NaN, end = start] = range.split(/[-\u2013]/).map(Number);
    if (end < start || end - start > MAX_RANGE_SPAN) return [];
    for (let index = start; index <= end; index += 1) indices.push(index);
  }
  return indices;
}

// A group with an unknown number is more likely an interval or a list of
// values than a citation, so it resolves to nothing.
function cited_sources(
  group: string,
  citations: CitationMap,
): AssistantCitation[] {
  const indices = group_indices(group);
  const sources = indices.flatMap((index) => citations.get(index) ?? []);
  return sources.length === indices.length ? sources : [];
}

function split_citations(
  token: Token,
  state: StateCore,
  citations: CitationMap,
): Token[] {
  const parts: Token[] = [];
  let end = 0;

  const push_text = (content: string) => {
    if (content === "") return;
    const text = new state.Token("text", "", 0);
    text.content = content;
    text.level = token.level;
    parts.push(text);
  };

  for (const match of token.content.matchAll(CITATION_MARKER)) {
    const sources = cited_sources(match[1] ?? "", citations);
    if (sources.length === 0) continue;
    push_text(token.content.slice(end, match.index));
    for (const source of sources) {
      const chip = new state.Token(CITATION_TOKEN, "", 0);
      chip.meta = source;
      chip.level = token.level;
      parts.push(chip);
    }
    end = match.index + match[0].length;
  }
  push_text(token.content.slice(end));
  return parts;
}

function citation_rule(state: StateCore): void {
  const { citations } = state.env as CitationEnv;
  for (const block of state.tokens) {
    if (block.type !== "inline" || !block.children) continue;
    let in_bare_url = false;
    block.children = block.children.flatMap((token) => {
      if (token.info === "auto") in_bare_url = token.type === "link_open";
      return token.type === "text" && !in_bare_url
        ? split_citations(token, state, citations)
        : [token];
    });
  }
}

// Without this rule, markdown-it reads a source list line ("[1]: notes/a.md")
// as a link definition: the line disappears and each [1] becomes a link.
function citation_definition_rule(
  state: StateBlock,
  start_line: number,
  end_line: number,
  silent: boolean,
): boolean {
  const { citations } = state.env as CitationEnv;
  const line = state
    .getLines(start_line, start_line + 1, state.blkIndent, false)
    .trimStart();
  const group = CITATION_DEFINITION.exec(line)?.[1] ?? "";
  if (cited_sources(group, citations).length === 0) return false;
  const paragraph_rule = state.md.block.ruler.getRules("").at(-1);
  return paragraph_rule?.(state, start_line, end_line, silent) ?? false;
}

// The one Markdown grammar for answers: the display and the stored source list
// both read their citations from its tokens.
export function create_citation_markdown(): MarkdownIt {
  const md = new MarkdownIt({
    html: false,
    linkify: true,
    typographer: false,
  }).enable(["table", "strikethrough"]);
  md.block.ruler.before(
    "reference",
    "citation_definition",
    citation_definition_rule,
  );
  // After text_join, an escaped marker looks the same as a citation marker
  md.core.ruler.before("text_join", CITATION_TOKEN, citation_rule);
  return md;
}

const md = create_citation_markdown();

export function resolve_citations(
  text: string,
  citation_map: CitationMap,
): AssistantCitation[] {
  const env: CitationEnv = { citations: citation_map };
  const cited = md
    .parse(text, env)
    .flatMap((block) => block.children ?? [])
    .filter((token) => token.type === CITATION_TOKEN)
    .map((token) => token.meta as AssistantCitation);
  return [...new Set(cited)];
}

export function strip_citations(
  text: string,
  citations: AssistantCitation[],
): string {
  const citation_map = build_citation_map(citations);
  return text.replace(
    CODE_OR_MARKER,
    (match: string, code_ticks: string | undefined, group?: string) =>
      code_ticks || cited_sources(group ?? "", citation_map).length === 0
        ? match
        : "",
  );
}

export function build_citation_map(
  citations: AssistantCitation[],
): CitationMap {
  return new Map(citations.map((c) => [c.index, c]));
}
