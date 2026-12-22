import {
  CITATION_TOKEN,
  create_citation_markdown,
} from "$lib/features/assistant/domain/chat_citations";
import { get_default_allowlist, sanitize_html } from "$lib/shared/html";
import type { AssistantCitation } from "$lib/features/assistant/types/session";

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

const md = create_citation_markdown();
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
  return sanitize_html(md.render(content, { citations }), {
    allowed_elements: ALLOWED_ELEMENTS,
  });
}
