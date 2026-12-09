import type { Info, State, Unsafe } from "mdast-util-to-markdown";
import type { Html, Root, Text } from "mdast";
import { visit } from "unist-util-visit";
import { classifyCharacter } from "micromark-util-classify-character";
import {
  normalize_footnote_label,
  parse_footnote_definition,
} from "$lib/features/editor/domain/footnotes";

const CHARACTER_GROUP_WHITESPACE = 1;
const CHARACTER_GROUP_PUNCTUATION = 2;

type FlankClass = "ws" | "punct" | "other";

const HEADING_HASH_UNSAFE: Unsafe = {
  atBreak: true,
  character: "#",
  after: "#{0,5}(?:[\\t \\r\\n]|$)",
};

const FOOTNOTE_REF_TEXT = /(\\*)\[\^([^\]\s]+)\]/g;

const LINK_LABEL = String.raw`(?:[^[\]\\]|\\[\s\S])+`;
const LINK_DEFINITION = new RegExp(String.raw`^\[(${LINK_LABEL})\]:`);
const BRACKET_GROUP = new RegExp(
  String.raw`(?<![\\[])(\\*)\[(?!\[)(${LINK_LABEL})\](?=(\[(?:${LINK_LABEL})?\])?)`,
  "g",
);
const TASK_MARKER = /^\[(?:[ \txX]\](?=[ \t\n])|[-/]\])/;

export function mark_defined_labels(tree: Root): void {
  const defined = new Set<string>();
  const texts: Text[] = [];
  visit(tree, (node) => {
    if (node.type === "text") texts.push(node);
    else if (node.type === "html") add_link_definition_label(defined, node);
    else if (node.type === ("rawFootnoteDefinition" as string)) {
      const source = (node as unknown as { value: string }).value;
      const label = parse_footnote_definition(source)?.label;
      if (label) defined.add(normalize_footnote_label(label));
    }
  });
  if (defined.size === 0) return;
  for (const text of texts) {
    text.data = { defined } as Text["data"];
  }
}

function add_link_definition_label(defined: Set<string>, node: Html): void {
  const label = definition_label(node.value);
  if (label) defined.add(link_label_key(label));
}

function definition_label(source: string): string | undefined {
  const label = LINK_DEFINITION.exec(source)?.[1];
  return label?.trim() ? label : undefined;
}

// Link labels share the set with footnote labels; the brackets keep them
// apart. Labels match case-folded with whitespace collapsed, as in CommonMark.
function link_label_key(label: string): string {
  const folded = label
    .replace(/[\t\n\r ]+/g, " ")
    .trim()
    .toLowerCase()
    .toUpperCase();
  return `[${folded}]`;
}

function has_link_labels(defined: Set<string>): boolean {
  for (const key of defined) if (key.startsWith("[")) return true;
  return false;
}

function escape_literal_footnote_refs(
  s: string,
  defined: Set<string> | undefined,
): string {
  if (!defined) return s;
  return s.replace(
    FOOTNOTE_REF_TEXT,
    (match, slashes: string, label: string) =>
      slashes.length % 2 === 0 && defined.has(normalize_footnote_label(label))
        ? `${slashes}\\[^${label}]`
        : match,
  );
}

export function safe_text(
  state: State,
  value: string,
  info: Info,
  defined_labels?: Set<string>,
): string {
  const original_unsafe = state.unsafe;
  state.unsafe = original_unsafe.filter((u) => {
    if (u.character === "&" && u.after === "[#A-Za-z]") return false;
    if (u.character === "<") return false;
    if (u.character === "[") return false;
    if (u.character === "(") return false;
    if (u.character === "`") return false;
    if (
      (u.character === "*" || u.character === "_" || u.character === "~") &&
      u.inConstruct === "phrasing"
    ) {
      return false;
    }
    if (u.character === "=" && u.atBreak === true) return false;
    if (u.character === "#" && u.atBreak === true) return false;
    if (
      (u.character === " " || u.character === "\t") &&
      u.inConstruct === "phrasing" &&
      u.after === "[\\r\\n]"
    ) {
      return false;
    }
    return true;
  });
  state.unsafe.push(HEADING_HASH_UNSAFE);

  let result: string;
  try {
    result = state.safe(value, info);
  } finally {
    state.unsafe = original_unsafe;
  }

  return escape_literal_footnote_refs(
    escape_bracket_literals(
      escape_parsed_openers(
        escape_entity_ampersands(escape_active_delimiter_runs(result, info)),
      ),
      state,
      info,
      defined_labels,
    ),
    defined_labels,
  );
}

// A bare `[` stays text unless it opens a task marker or a definition at the
// start of a block, or a reference to a label that the note defines.
function escape_bracket_literals(
  s: string,
  state: State,
  info: Info,
  defined: Set<string> | undefined,
): string {
  const opened = opens_block_construct(s, state, info) ? `\\${s}` : s;
  return defined && has_link_labels(defined)
    ? escape_defined_references(opened, info, defined)
    : opened;
}

function opens_block_construct(s: string, state: State, info: Info): boolean {
  if (!starts_paragraph(state, info)) return false;
  return (
    (starts_list_item(state) && TASK_MARKER.test(s)) ||
    definition_label(s) !== undefined
  );
}

function starts_paragraph(state: State, info: Info): boolean {
  const { stack, indexStack } = state;
  return (
    stack.at(-1) === "phrasing" &&
    stack.at(-2) === "paragraph" &&
    indexStack.at(-1) === 0 &&
    !follows_task_checkbox(info)
  );
}

function starts_list_item(state: State): boolean {
  return state.stack.at(-3) === "listItem" && state.indexStack.at(-2) === 0;
}

// The GFM list item handler moves the tracker past `[ ] ` without shifting
// the line, so text after a checkbox starts right of its container prefix.
function follows_task_checkbox(info: Info): boolean {
  return info.now.column - 1 > info.lineShift;
}

function escape_defined_references(
  s: string,
  info: Info,
  defined: Set<string>,
): string {
  return s.replace(
    BRACKET_GROUP,
    (
      match,
      slashes: string,
      label: string,
      next: string | undefined,
      offset: number,
    ) => {
      const joins_next_node =
        offset + match.length === s.length && info.after === "[";
      return slashes.length % 2 === 0 &&
        forms_reference(label, next, joins_next_node, defined)
        ? `${slashes}\\[${label}]`
        : match;
    },
  );
}

// `[label]` links as a shortcut or collapsed reference. In `[text][label]`
// only the second label counts, so `[text]` alone does not decide it. The
// label of a following node that opens with `[` is not visible here, so a
// group that touches one is escaped.
function forms_reference(
  label: string,
  next: string | undefined,
  joins_next_node: boolean,
  defined: Set<string>,
): boolean {
  if (next === undefined) {
    return defined.has(link_label_key(label)) || joins_next_node;
  }
  const reference_label = next === "[]" ? label : next.slice(1, -1);
  return defined.has(link_label_key(reference_label));
}

const LINK_OPENER = /(?<!\\)\[(?=[^\]]*\]\()/g;
const HTML_OPENER =
  /(?<!\\)<(?=[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?\/?>|\/[A-Za-z][A-Za-z0-9-]*\s*>|!--|[A-Za-z][A-Za-z0-9+.-]{1,31}:[^\s<>]*>|[^\s<>@]+@[^\s<>]+>)/g;
const HIGHLIGHT_SPAN = /(?<!\\)==[\s\S]+?==/g;
const BACKTICK_RUN = /(?<!\\)`+/g;

// `[`, `<`, `` ` `` and `=` are left bare by the narrowed escaper, so they
// are escaped here only where the text would otherwise parse as a link,
// HTML, autolink, code span or highlight. `[[` stays bare: wikilinks are
// still text at this stage.
function escape_parsed_openers(s: string): string {
  return escape_code_span_backticks(
    s
      .replace(LINK_OPENER, "\\[")
      .replace(HTML_OPENER, "\\<")
      .replace(HIGHLIGHT_SPAN, (span) => `\\${span}`),
  );
}

function escape_code_span_backticks(s: string): string {
  const runs = [...s.matchAll(BACKTICK_RUN)].map((m) => m[0].length);
  const forms_span = runs.some((n, i) => runs.indexOf(n, i + 1) !== -1);
  return forms_span ? s.replace(/(?<!\\)`/g, "\\`") : s;
}

function escape_entity_ampersands(s: string): string {
  return s.replace(
    /(?<!\\)&(?=(#[0-9]+|#[xX][0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]*);)/g,
    (match, body: string) =>
      is_whitespace_numeric_char_ref(body) ? match : `\\${match}`,
  );
}

function is_whitespace_numeric_char_ref(body: string): boolean {
  if (body.charCodeAt(0) !== 0x23 /* '#' */) return false;
  const code =
    body[1] === "x" || body[1] === "X"
      ? Number.parseInt(body.slice(2), 16)
      : Number.parseInt(body.slice(1), 10);
  return (
    code === 0x09 ||
    code === 0x0a ||
    code === 0x0b ||
    code === 0x0c ||
    code === 0x0d ||
    code === 0x20
  );
}

function classify_flank(code: number): FlankClass {
  if (Number.isNaN(code)) return "ws";
  const group = classifyCharacter(code);
  if (group === CHARACTER_GROUP_WHITESPACE) return "ws";
  if (group === CHARACTER_GROUP_PUNCTUATION) return "punct";
  return "other";
}

function is_active_delimiter_run(
  marker: "*" | "_" | "~",
  before_code: number,
  after_code: number,
): boolean {
  const before = classify_flank(before_code);
  const after = classify_flank(after_code);
  const left_flanking =
    after !== "ws" && (after === "other" || before !== "other");
  const right_flanking =
    before !== "ws" && (before === "other" || after !== "other");
  if (marker === "_") {
    const can_open = left_flanking && (!right_flanking || before === "punct");
    const can_close = right_flanking && (!left_flanking || after === "punct");
    return can_open || can_close;
  }
  return left_flanking || right_flanking;
}

function is_setext_underline_shape(
  value: string,
  run_end: number,
  info: Info,
): boolean {
  let k = run_end;
  while (k < value.length && (value[k] === " " || value[k] === "\t")) k++;
  if (k < value.length) return value[k] === "\n" || value[k] === "\r";
  const next = info.after.charCodeAt(0);
  return Number.isNaN(next) || next === 0x0a || next === 0x0d;
}

function escape_active_delimiter_runs(value: string, info: Info): string {
  let result = "";
  let i = 0;
  while (i < value.length) {
    const ch = value.charAt(i);
    if (ch === "\\") {
      result += value.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === "*" || ch === "_" || ch === "~" || ch === "=") {
      let j = i + 1;
      while (j < value.length && value.charAt(j) === ch) j++;
      const before_code =
        i === 0
          ? info.before.charCodeAt(info.before.length - 1)
          : value.charCodeAt(i - 1);
      if (ch === "=") {
        const at_line_start =
          Number.isNaN(before_code) ||
          before_code === 0x0a ||
          before_code === 0x0d;
        result +=
          at_line_start && is_setext_underline_shape(value, j, info)
            ? `\\${value.slice(i, j)}`
            : value.slice(i, j);
      } else {
        const after_code =
          j < value.length ? value.charCodeAt(j) : info.after.charCodeAt(0);
        result += is_active_delimiter_run(ch, before_code, after_code)
          ? `\\${ch}`.repeat(j - i)
          : value.slice(i, j);
      }
      i = j;
      continue;
    }
    result += ch;
    i += 1;
  }
  return result;
}
