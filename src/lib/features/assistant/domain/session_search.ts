import type { AssistantMessage } from "$lib/features/assistant/types/session";

const EXCERPT_BEFORE = 30;
const EXCERPT_LENGTH = 120;

export function search_words(query: string): string[] {
  return query.toLowerCase().split(/\s+/).filter(Boolean);
}

export function has_words(text: string, words: string[]): boolean {
  const lower = text.toLowerCase();
  return words.every((word) => lower.includes(word));
}

// What the transcript shows as text: the questions and the answers.
export function searchable_text(messages: AssistantMessage[]): string {
  return messages
    .filter((message) => message.role !== "tool")
    .map((message) => message.content)
    .join("\n");
}

// The text around the first word that the chat holds. Empty when only the title
// holds the words, and null when the chat does not match.
export function find_excerpt(
  title: string,
  text: string,
  words: string[],
): string | null {
  const lower = text.toLowerCase();
  const lower_title = title.toLowerCase();
  const places = words.map((word) => lower.indexOf(word));
  const is_match = words.every(
    (word, index) => places[index] !== -1 || lower_title.includes(word),
  );
  if (!is_match) return null;
  const at = places.find((place) => place !== -1);
  if (at === undefined) return "";
  const start = Math.max(0, at - EXCERPT_BEFORE);
  const end = start + EXCERPT_LENGTH;
  const excerpt = text.slice(start, end).replace(/\s+/g, " ").trim();
  return `${start > 0 ? "…" : ""}${excerpt}${end < text.length ? "…" : ""}`;
}
