import MarkdownIt from "markdown-it";
import type StateBlock from "markdown-it/lib/rules_block/state_block.mjs";
import type StateCore from "markdown-it/lib/rules_core/state_core.mjs";
import type Token from "markdown-it/lib/token.mjs";
import { get_default_allowlist, sanitize_html } from "$lib/shared/html";
import type { AssistantCitation } from "$lib/features/assistant/types/session";

type RenderEnv = { citations: Map<number, AssistantCitation> };

const CITATION_MARKER = /\[(\d+)\]/g;
const CITATION_DEFINITION = /^\[\s*(\d+)\s*\]:/;
const CITATION_TOKEN = "citation";

export const CITATION_INDEX_ATTR = "data-citation-index";

const CITATION_BUTTON_CLASS =
  "mx-0.5 inline-flex select-text items-center rounded bg-muted px-1 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-accent-foreground";

function escape_attr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function citation_button(citation: AssistantCitation): string {
  const index = String(citation.index);
  return (
    `<button type="button" class="${CITATION_BUTTON_CLASS}" ` +
    `${CITATION_INDEX_ATTR}="${index}" ` +
    `title="${escape_attr(citation.title)}">[${index}]</button>`
  );
}

function split_citations(
  token: Token,
  state: StateCore,
  citations: RenderEnv["citations"],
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
    const citation = citations.get(Number(match[1]));
    if (!citation) continue;
    push_text(token.content.slice(end, match.index));
    const chip = new state.Token(CITATION_TOKEN, "", 0);
    chip.meta = citation;
    chip.level = token.level;
    parts.push(chip);
    end = match.index + match[0].length;
  }
  push_text(token.content.slice(end));
  return parts;
}

function citation_rule(state: StateCore): void {
  const { citations } = state.env as RenderEnv;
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
  const { citations } = state.env as RenderEnv;
  const line = state
    .getLines(start_line, start_line + 1, state.blkIndent, false)
    .trimStart();
  const index = CITATION_DEFINITION.exec(line)?.[1];
  if (index === undefined || !citations.has(Number(index))) return false;
  const paragraph_rule = state.md.block.ruler.getRules("").at(-1);
  return paragraph_rule?.(state, start_line, end_line, silent) ?? false;
}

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
md.core.ruler.before("text_join", "citation", citation_rule);
md.renderer.rules[CITATION_TOKEN] = (tokens, index) =>
  citation_button(tokens[index]?.meta as AssistantCitation);

const ALLOWED_ELEMENTS = get_default_allowlist().set(
  "button",
  new Set(["type", CITATION_INDEX_ATTR]),
);

export function render_rag_markdown(
  content: string,
  citations: Map<number, AssistantCitation>,
): string {
  const env: RenderEnv = { citations };
  return sanitize_html(md.render(content, env), {
    allowed_elements: ALLOWED_ELEMENTS,
  });
}
