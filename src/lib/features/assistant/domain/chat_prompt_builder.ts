import type { AssistantMessage } from "$lib/features/assistant/types/session";
import type { ResolvedAttachment } from "$lib/features/assistant/types/attachment";
import type { AssistantRetrievedContext } from "$lib/features/assistant/types/chat_stream";
import type { RetrievalDateWindow } from "$lib/features/assistant/types/retrieval";
import type { AiMessage } from "$lib/features/ai";
import {
  DEFAULT_CHARS_PER_TOKEN,
  shorten_to,
} from "$lib/features/assistant/domain/context_assembler";

const DEFAULT_HISTORY_TOKEN_BUDGET = 1500;
const MAX_TURN_SHARE = 0.75;
const MIN_SHORTENED_TURN_CHARS = 100;
const CITATION_MARKER = /\s*\[\d+\]/g;

export function section(label: string, value: string): string {
  return `<${label}>\n${value}\n</${label}>`;
}

const SYSTEM_PROMPT = [
  "You are a research assistant answering questions about the user's personal note vault.",
  "Use ONLY the retrieved notes provided in <retrieved_context> as evidence. Do not rely on outside knowledge.",
  "Earlier turns of this conversation arrive as prior messages; use them to interpret follow-up questions, but still answer using the retrieved notes as evidence.",
  "Cite every factual claim with a bracketed source number like [1] that matches the number of the source you used. You may cite multiple sources, e.g. [1][3].",
  "Only cite source numbers that appear in <retrieved_context>. Never invent a citation.",
  "If the retrieved notes do not contain enough information to answer, say you could not find it in the vault. Do not guess.",
  "Some retrieved notes are memories you saved in earlier sessions (frontmatter memory: true); treat them as what you already know about the user and cite them like any other source.",
  "Answer in clear, concise markdown.",
].join("\n");

// The attachment is first-party material, not a retrieved source: it carries
// no citation number and must not be cited with brackets.
const ATTACHMENT_SYSTEM_LINE =
  "The user has attached a document, provided in <attached_document>. Treat it as first-party evidence alongside any retrieved notes. It has no source number — do not cite it with brackets.";

function format_day(ms: number): string {
  const day = new Date(ms);
  return [day.getFullYear(), day.getMonth() + 1, day.getDate()]
    .map((part) => String(part).padStart(2, "0"))
    .join("-");
}

// `end_ms` is exclusive: "yesterday" ends at the midnight that starts today.
function date_window_line(
  window: RetrievalDateWindow,
  has_retrieved_note: boolean,
): string {
  const days = `from ${format_day(window.start_ms)} to ${format_day(window.end_ms - 1)}`;
  if (window.applied) {
    return `The vault search was limited to notes last modified ${days}. Mentioned notes and memories can be from other dates.`;
  }
  if (!has_retrieved_note) {
    return `The question asks for notes last modified ${days}. The vault search added no note to the context. Mentioned notes and memories can be from any date.`;
  }
  if (window.keyword_only) {
    return `Only a keyword search ran for notes last modified ${days}, and it matched none. Notes from those dates can still exist. That date limit was removed, so the retrieved notes can be from any date. Say this in your answer.`;
  }
  return `The vault search found no matching note last modified ${days}. That date limit was removed, so the retrieved notes are from other dates. Say this in your answer. Mentioned notes and memories can be from any date.`;
}

function format_source(context: AssistantRetrievedContext): string {
  const attrs = `index="${context.index}" path="${context.note_path}" title="${context.title}"`;
  return `<source ${attrs}>\n${context.text}\n</source>`;
}

// Providers reject a conversation whose first non-system message is the
// assistant's, which truncation can easily produce.
function drop_leading_assistant(turns: AiMessage[]): AiMessage[] {
  let start = 0;
  while (turns[start]?.role === "assistant") start += 1;
  return turns.slice(start);
}

// Newest first. A message that is too long is shortened to a share of what is
// left, so the messages before it still have room. Until the newest question
// is in, no answer may take more than that share.
function build_history(
  history: AssistantMessage[],
  token_budget: number,
): AiMessage[] {
  const kept: AiMessage[] = [];
  let remaining = token_budget * DEFAULT_CHARS_PER_TOKEN;
  let has_question = false;
  for (const { role, content: raw } of [...history].reverse()) {
    if (role !== "user" && role !== "assistant") continue;
    let content = raw.replace(CITATION_MARKER, "").trim();
    if (content === "") continue;
    const share = Math.floor(remaining * MAX_TURN_SHARE);
    const is_last_answer = role === "assistant" && !has_question;
    if (content.length > (is_last_answer ? share : remaining)) {
      if (share < MIN_SHORTENED_TURN_CHARS) break;
      content = shorten_to(content, share);
    }
    kept.unshift({ role, content });
    remaining -= content.length;
    has_question ||= role === "user";
  }
  return drop_leading_assistant(kept);
}

export function build_chat_prompt(input: {
  question: string;
  contexts: AssistantRetrievedContext[];
  history?: AssistantMessage[];
  history_token_budget?: number;
  attachment?: ResolvedAttachment;
  date_window?: RetrievalDateWindow;
  has_retrieved_note?: boolean;
}): { system_prompt: string; history: AiMessage[]; user_prompt: string } {
  const parts: string[] = [];
  if (input.attachment) {
    parts.push(
      `<attached_document path="${input.attachment.path}" title="${input.attachment.title}">\n${input.attachment.content}\n</attached_document>`,
    );
  }
  if (input.contexts.length > 0) {
    parts.push(
      section(
        "retrieved_context",
        input.contexts.map(format_source).join("\n\n"),
      ),
    );
  }
  parts.push(section("question", input.question.trim()));

  return {
    system_prompt: [
      SYSTEM_PROMPT,
      ...(input.attachment ? [ATTACHMENT_SYSTEM_LINE] : []),
      ...(input.date_window
        ? [
            date_window_line(
              input.date_window,
              input.has_retrieved_note ?? false,
            ),
          ]
        : []),
    ].join("\n"),
    history: build_history(
      input.history ?? [],
      input.history_token_budget ?? DEFAULT_HISTORY_TOKEN_BUDGET,
    ),
    user_prompt: parts.join("\n\n"),
  };
}
