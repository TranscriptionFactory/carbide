import type { DslSuggestion } from "$lib/shared/types/dsl_suggestion";

const TRIGGER_RE = /(^|\s)(@|\[\[)(\[?)([^\n@\]]*)$/;

export type MentionTrigger = {
  from: number;
  partial: string;
  // A wiki link names a note, so `[[` offers no folder, tag or Base.
  notes_only: boolean;
};

export function find_mention_trigger(
  text_before_cursor: string,
): MentionTrigger | null {
  const match = TRIGGER_RE.exec(text_before_cursor);
  if (!match) return null;
  const partial = match[4] ?? "";
  if (partial.startsWith(" ")) return null;
  return {
    from: match.index + (match[1]?.length ?? 0),
    partial,
    notes_only: match[2] === "[[",
  };
}

// After a space the user can be writing the rest of the sentence. The list stays
// only for names that contain all of the text, so Enter still sends a question.
export function keep_spaced_matches(
  items: DslSuggestion[],
  partial: string,
): DslSuggestion[] {
  if (!/\s/.test(partial)) return items;
  const typed = partial.toLowerCase();
  return items.filter((item) =>
    [item.label, item.kind === "note" ? (item.detail ?? "") : item.insert].some(
      (name) => name.toLowerCase().includes(typed),
    ),
  );
}
