import { visit } from "unist-util-visit";
import {
  format_wiki_target_display,
  parse_to_mdast,
} from "$lib/features/editor";
import type { AmbientNotice } from "$lib/features/assistant/types/ambient";

// Mirrors `wiki_link_plugin`'s own regex and display rule exactly, so what this
// rewrites is precisely what the editor rendered — group 1 is the target,
// group 2 the optional alias, and the displayed text is the alias when present.
const WIKI_LINK_RE = /\[\[([^\]\n]+?)(?:\|([^\]\n]+?))?\]\]/g;
const WIKI_LINK_OR_EMBED_RE = new RegExp(
  `(?:(?<!\\\\)!)?${WIKI_LINK_RE.source}`,
  "g",
);

type Range = { start: number; end: number };

// I6: this derives the DRAFT TEXT of a proposal, never a write. The caller
// turns it into a Proposal that still needs its own accept in the review
// centre — two explicit user acts, by construction.
//
// Returns null when no edit is derivable, and the caller must then enqueue
// nothing. A notice kind with no deterministic single-note repair (orphan_note)
// takes that path by design rather than fabricating a change.
export function build_notice_draft_text(
  notice: AmbientNotice,
  markdown: string,
): string | null {
  if (notice.kind === "missing_link") {
    return build_append_link_draft(notice, markdown);
  }
  if (notice.kind !== "stale_link") return null;
  return build_remove_link_draft(notice, markdown);
}

export function notice_no_edit_reason(notice: AmbientNotice): string | null {
  if (!notice.target_path) return null;
  const target = format_wiki_target_display(notice.target_path);
  switch (notice.kind) {
    case "stale_link":
      return `No wiki link to ${target} was found in the text of this note, so no edit was proposed.`;
    case "missing_link":
      return `This note already links to ${target}, so no edit was proposed.`;
    case "orphan_note":
      return null;
  }
}

function build_remove_link_draft(
  notice: AmbientNotice,
  markdown: string,
): string | null {
  const literal_ranges = find_literal_ranges(markdown);
  let changed = false;

  const draft = markdown.replace(
    WIKI_LINK_OR_EMBED_RE,
    (whole: string, raw: string, alias: string | undefined, at: number) => {
      if (indexed_target_path(raw) !== notice.target_path) return whole;
      if (literal_ranges.some(({ start, end }) => at >= start && at < end))
        return whole;
      changed = true;
      return alias?.trim() || format_wiki_target_display(raw.trim());
    },
  );

  return changed ? draft : null;
}

// Mirrors how the link index stores a target that no note resolves:
// `resolve_wikilink_targets` in search/db.rs appends `.md` and nothing else.
function indexed_target_path(raw: string): string {
  const path = raw.trim().split("#")[0] ?? "";
  return path.endsWith(".md") ? path : `${path}.md`;
}

function find_literal_ranges(markdown: string): Range[] {
  const ranges: Range[] = [];
  visit(parse_to_mdast(markdown), ["code", "inlineCode", "yaml"], (node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (start !== undefined && end !== undefined) ranges.push({ start, end });
  });
  return ranges;
}

// Appends `[[target]]` on its own line after one blank line. The buffer may
// have gained the link since the scan, in which case there is nothing to
// propose.
function build_append_link_draft(
  notice: AmbientNotice,
  markdown: string,
): string | null {
  if (!notice.target_path) return null;

  const target = format_wiki_target_display(notice.target_path);
  if (links_to(markdown, target)) return null;

  const body = markdown.replace(/\s+$/, "");
  return body ? `${body}\n\n[[${target}]]\n` : `[[${target}]]\n`;
}

function links_to(markdown: string, target: string): boolean {
  for (const [, raw] of markdown.matchAll(WIKI_LINK_RE)) {
    const path = raw?.split("#")[0] ?? "";
    if (format_wiki_target_display(path) === target) return true;
  }
  return false;
}
