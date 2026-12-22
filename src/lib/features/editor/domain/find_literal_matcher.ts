import type { Node as ProseNode } from "prosemirror-model";
import type { FindMatchRange, FindOptions } from "./find_types";

interface TextMatchRange {
  start: number;
  end: number;
  text: string;
}

const ASCII_WORD_RE = /[A-Za-z0-9_]/;
const PATTERN_SYNTAX_RE = /[\\^$.*+?()[\]{}|/]/g;

function is_ascii_word_char(char: string | undefined): boolean {
  return char !== undefined && ASCII_WORD_RE.test(char);
}

function is_whole_word_match(
  text: string,
  start: number,
  end: number,
): boolean {
  return !is_ascii_word_char(text[start - 1]) && !is_ascii_word_char(text[end]);
}

// A lower-cased copy of the text can differ from it in length ("İ" becomes two
// code units), so the pattern folds case and the offsets stay in the original.
function literal_pattern(query: string, case_sensitive: boolean): RegExp {
  return new RegExp(
    query.replace(PATTERN_SYNTAX_RE, "\\$&"),
    case_sensitive ? "gu" : "giu",
  );
}

export function find_literal_matches_in_text(
  text: string,
  query: string,
  options: FindOptions,
): TextMatchRange[] {
  if (query.length === 0) return [];

  const matches: TextMatchRange[] = [];
  for (const { index, 0: matched } of text.matchAll(
    literal_pattern(query, options.case_sensitive),
  )) {
    const end = index + matched.length;
    if (!options.whole_word || is_whole_word_match(text, index, end)) {
      matches.push({ start: index, end, text: matched });
    }
  }

  return matches;
}

export function find_literal_matches_in_doc(
  doc: ProseNode,
  query: string,
  options: FindOptions,
): FindMatchRange[] {
  if (query.length === 0) return [];

  const matches: FindMatchRange[] = [];
  const collect = (node: ProseNode, pos: number) => {
    if (!node.isText || typeof node.text !== "string") return;
    for (const match of find_literal_matches_in_text(
      node.text,
      query,
      options,
    )) {
      matches.push({
        from: pos + match.start,
        to: pos + match.end,
        text: match.text,
      });
    }
  };

  const range = options.scope === "document" ? undefined : options.range;
  if (!range) {
    doc.descendants(collect);
    return matches;
  }

  // nodesBetween visits every node that overlaps the range, so a text node
  // straddling an edge still yields matches outside it.
  doc.nodesBetween(range.from, range.to, collect);
  return matches.filter(
    (match) => match.from >= range.from && match.to <= range.to,
  );
}
