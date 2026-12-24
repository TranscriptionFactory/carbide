// "Edit the open tab" asks for search/replace blocks instead of the whole
// document, so a reply costs tokens in proportion to the change rather than to
// the note. Matching follows the MCP str_replace rule in shared_ops.rs: a
// search text must match exactly one place, because a guessed location is a
// silent corruption the review diff might not catch. When no exact place
// exists, the same rule runs on a normalized copy, because a model often writes
// the plain form of a no-break space, a curly quote, a tab, a decomposed accent
// or a CRLF line end.

import { section } from "$lib/features/assistant/domain/chat_prompt_builder";

export type EditBlock = { search: string; replace: string };

export type ParsedEditReply =
  | { status: "edits"; blocks: EditBlock[] }
  | { status: "no_edits"; reply: string }
  | { status: "malformed" };

export type EditBlocksResult =
  | { status: "applied"; content: string }
  | { status: "failed"; message: string };

// One newline after each opening tag and before each closing tag belongs to
// the block layout, not to the text.
const EDIT_BLOCK =
  /<search>\n?([\s\S]*?)\n?<\/search>\s*<replace>\n?([\s\S]*?)\n?<\/replace>/g;
const SEARCH_OPEN = /<search>/g;
const REPLACE_CLOSE = /<\/replace>/g;
const EDIT_OPEN = /<edit>/g;
const EDIT_CLOSE = /<\/edit>/g;
const CUT_EDIT_OPEN = /<(?:e(?:d(?:it?)?)?)?$/;

export function format_edit_block(search: string, replace: string): string {
  return section(
    "edit",
    `${section("search", search)}\n${section("replace", replace)}`,
  );
}

export function parse_edit_blocks(reply: string): ParsedEditReply {
  const opened = reply.match(SEARCH_OPEN)?.length ?? 0;
  if (opened === 0) return { status: "no_edits", reply: reply.trim() };

  const blocks = [...reply.matchAll(EDIT_BLOCK)].map(
    ([, search = "", replace = ""]) => ({ search, replace }),
  );
  // A block that never closes is either dropped or swallows its neighbour;
  // applying the rest would propose only part of what the model meant. A
  // replace text that holds its own closing tag ends too early in the same way.
  const closed = reply.match(REPLACE_CLOSE)?.length ?? 0;
  if (
    blocks.length !== opened ||
    blocks.length !== closed ||
    is_cut_between_blocks(reply)
  ) {
    return { status: "malformed" };
  }
  return { status: "edits", blocks };
}

// The text of a block can name the edit tag, so only the text around the blocks
// counts.
function is_cut_between_blocks(reply: string): boolean {
  const around = reply.replace(EDIT_BLOCK, "");
  const opened = around.match(EDIT_OPEN)?.length ?? 0;
  const closed = around.match(EDIT_CLOSE)?.length ?? 0;
  return opened !== closed || CUT_EDIT_OPEN.test(around.trimEnd());
}

export function apply_edit_blocks(
  content: string,
  blocks: EditBlock[],
): EditBlocksResult {
  let current = content;
  for (const [index, block] of blocks.entries()) {
    const result = apply_edit_block(current, block);
    if (result.status === "failed") {
      return {
        status: "failed",
        message: `Edit ${String(index + 1)} of ${String(blocks.length)}: ${result.message}`,
      };
    }
    current = result.content;
  }
  return { status: "applied", content: current };
}

function apply_edit_block(
  content: string,
  { search, replace }: EditBlock,
): EditBlocksResult {
  if (search === "") {
    return content.trim() === ""
      ? { status: "applied", content: replace }
      : {
          status: "failed",
          message:
            "its search text is empty, which works only on an empty document.",
        };
  }
  const exact = find_places(content, search);
  if (exact.length === 0) {
    return apply_normalized_edit(content, { search, replace });
  }
  if (exact.length > 1) return ambiguous(exact.length);
  const start = exact[0] ?? 0;
  const end = start + search.length;
  return {
    status: "applied",
    content:
      content.slice(0, start) +
      with_line_end(replace, line_end_at(content, start, end)) +
      content.slice(end),
  };
}

function apply_normalized_edit(
  content: string,
  block: EditBlock,
): EditBlocksResult {
  const search = with_line_end(block.search, "\n");
  const replace = with_line_end(block.replace, "\n");
  const note = normalize(content);
  const needle = normalize(search).text;
  const places = find_places(note.text, needle);
  if (places.length > 1) return ambiguous(places.length);
  const at = places[0];
  const start = at === undefined ? null : source_offset(note, at);
  const end = at === undefined ? null : source_offset(note, at + needle.length);
  if (at === undefined || start === null || end === null) {
    return { status: "failed", message: "its search text was not found." };
  }

  // The text that search and replace share stays as the note has it, unless a
  // cut there would split a character of the note.
  const { head, tail } = shared_ends(search, replace);
  const head_text = normalize(search.slice(0, head)).text;
  const middle_text = normalize(search.slice(head, search.length - tail)).text;
  const tail_text = normalize(search.slice(search.length - tail)).text;
  const head_end = source_offset(note, at + head_text.length);
  const tail_start = source_offset(note, at + needle.length - tail_text.length);
  const keeps_ends = head_text + middle_text + tail_text === needle;
  const changed =
    keeps_ends && head_end !== null && tail_start !== null
      ? {
          start: head_end,
          end: tail_start,
          text: replace.slice(head, replace.length - tail),
        }
      : { start, end, text: replace };
  return {
    status: "applied",
    content:
      content.slice(0, changed.start) +
      with_line_end(changed.text, line_end_at(content, start, end)) +
      content.slice(changed.end),
  };
}

function ambiguous(count: number): EditBlocksResult {
  return {
    status: "failed",
    message: `its search text matches ${String(count)} places, not exactly one.`,
  };
}

function find_places(content: string, search: string): number[] {
  const places: number[] = [];
  let at = content.indexOf(search);
  while (at !== -1) {
    places.push(at);
    at = content.indexOf(search, at + 1);
  }
  return places;
}

function line_end_at(content: string, start: number, end: number): string {
  const match =
    /\r?\n/.exec(content.slice(start, end)) ?? /\r?\n/.exec(content);
  return match?.[0] ?? "\n";
}

function with_line_end(text: string, line_end: string): string {
  return text.replace(/\r?\n/g, line_end);
}

function shared_ends(
  left: string,
  right: string,
): { head: number; tail: number } {
  const limit = Math.min(left.length, right.length);
  let head = 0;
  while (head < limit && left[head] === right[head]) head++;
  let tail = 0;
  while (
    tail < limit - head &&
    left[left.length - tail - 1] === right[right.length - tail - 1]
  )
    tail++;
  return { head, tail };
}

type Substitution = {
  start: number;
  end: number;
  source_start: number;
  source_end: number;
};
type NormalizedText = { text: string; substitutions: Substitution[] };

const TAB_WIDTH = 4;
const VARIANT_FORM =
  /\r\n|\t|[\u00a0\u2000-\u200a\u202f\u205f\u3000]|[\u2018-\u201f]|\P{M}\p{M}+/gu;

function plain_form(variant: string): string {
  if (variant === "\r\n") return "\n";
  if (variant === "\t") return " ".repeat(TAB_WIDTH);
  if (/^[\u2018-\u201b]$/.test(variant)) return "'";
  if (/^[\u201c-\u201f]$/.test(variant)) return '"';
  if (/^\s$/.test(variant)) return " ";
  return variant.normalize("NFC");
}

function normalize(source: string): NormalizedText {
  const substitutions: Substitution[] = [];
  let shift = 0;
  const text = source.replace(VARIANT_FORM, (variant, source_start: number) => {
    const plain = plain_form(variant);
    const start = source_start + shift;
    substitutions.push({
      start,
      end: start + plain.length,
      source_start,
      source_end: source_start + variant.length,
    });
    shift += plain.length - variant.length;
    return plain;
  });
  return { text, substitutions };
}

// Null means that the offset is inside a substituted character, which has no
// matching place in the source.
function source_offset(
  { substitutions }: NormalizedText,
  offset: number,
): number | null {
  const before = substitutions.findLast(({ start }) => start < offset);
  if (!before) return offset;
  return offset < before.end ? null : before.source_end + offset - before.end;
}
