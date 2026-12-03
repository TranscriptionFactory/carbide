import type { OmnibarItem } from "$lib/shared/types/search";

export type PrefixHeading = { id: string; text: string; level: number };

export const NO_NOTE_HINT = "Open a note first";
export const NO_HEADINGS_HINT = "This note has no headings";
export const NO_MATCHING_HEADINGS_HINT = "No matching headings";
export const LINE_NUMBER_HINT = "Type a line number, e.g. :42";

const LINE_NUMBER = /^[1-9]\d*$/;

function hint(message: string): OmnibarItem[] {
  return [{ kind: "hint", message }];
}

export function build_heading_items(
  headings: readonly PrefixHeading[] | null,
  text: string,
): OmnibarItem[] {
  if (headings === null) return hint(NO_NOTE_HINT);
  if (headings.length === 0) return hint(NO_HEADINGS_HINT);
  const needle = text.toLowerCase();
  const matches = headings.filter((heading) =>
    heading.text.toLowerCase().includes(needle),
  );
  if (matches.length === 0) return hint(NO_MATCHING_HEADINGS_HINT);
  return matches.map((heading) => ({
    kind: "heading",
    heading_id: heading.id,
    text: heading.text,
    level: heading.level,
  }));
}

export function build_line_items(
  has_note: boolean,
  text: string,
): OmnibarItem[] {
  if (!has_note) return hint(NO_NOTE_HINT);
  if (!LINE_NUMBER.test(text)) return hint(LINE_NUMBER_HINT);
  return [{ kind: "line", line: Number(text) }];
}

export function build_tag_items(
  tags: readonly { tag: string; count: number }[],
): OmnibarItem[] {
  return [...tags]
    .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag))
    .map(({ tag, count }) => ({ kind: "tag", tag, count }));
}
