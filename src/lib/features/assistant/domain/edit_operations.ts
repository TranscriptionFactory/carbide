import { unified } from "unified";
import remarkParse from "remark-parse";
import remarkFrontmatter from "remark-frontmatter";
import { apply_proposal_hunks } from "$lib/features/assistant/domain/apply_proposal_hunks";
import { Document, isMap, isScalar, parseDocument } from "yaml";
import { compute_note_revision } from "$lib/features/assistant/domain/note_revision";
import type {
  EditOperation,
  OperationConflict,
} from "$lib/features/assistant/types/edit_operation";
import type {
  Proposal,
  ProposalHunk,
} from "$lib/features/assistant/types/proposal";

const heading_parser = unified()
  .use(remarkParse)
  .use(remarkFrontmatter, ["yaml"]);

type FrontmatterOperation = Extract<EditOperation, { kind: "set_frontmatter" }>;

type Span = { start: number; end: number; text: string; hunk_id: string };

export function rename_hunk_header(to_path: string): string {
  return `Rename to ${to_path}`;
}

export function valid_note_operation_path(path: unknown): path is string {
  return (
    typeof path === "string" &&
    /\.md$/i.test(path) &&
    !path.includes("\\") &&
    !path.startsWith("/") &&
    path
      .split("/")
      .every(
        (part) =>
          part !== "" && part !== "." && part !== ".." && !part.startsWith("."),
      )
  );
}

export function validate_edit_operations(proposal: Proposal): void {
  if (proposal.operations === undefined) return;
  if (
    !Array.isArray(proposal.operations) ||
    proposal.operations.length === 0 ||
    typeof proposal.base_content !== "string" ||
    compute_note_revision(proposal.base_content) !== proposal.base_revision
  )
    throw new Error("Invalid operation base content or revision");
  if (
    proposal.target.kind === "note" &&
    !valid_note_operation_path(proposal.target.note_path)
  )
    throw new Error("Invalid note operation target");
  const base = proposal.base_content;
  const ids = new Set(proposal.hunks.map((hunk) => hunk.id));
  if (
    ids.size !== proposal.hunks.length ||
    [...ids].some((id) => typeof id !== "string" || !id)
  )
    throw new Error("Invalid review hunk identifiers");
  for (const operation of proposal.operations) {
    if (
      !operation ||
      typeof operation !== "object" ||
      operation.base_revision !== proposal.base_revision ||
      !ids.has(operation.hunk_id)
    )
      throw new Error("Invalid operation revision or hunk");
    switch (operation.kind) {
      case "replace_span":
        if (
          !Number.isSafeInteger(operation.start) ||
          !Number.isSafeInteger(operation.end) ||
          operation.start < 0 ||
          operation.end < operation.start ||
          operation.end > proposal.base_content.length ||
          typeof operation.text !== "string" ||
          !utf16_boundary(proposal.base_content, operation.start) ||
          !utf16_boundary(proposal.base_content, operation.end)
        )
          throw new Error("Invalid replacement span");
        break;
      case "insert_at_heading":
        if (
          typeof operation.heading !== "string" ||
          !operation.heading.trim() ||
          typeof operation.text !== "string"
        )
          throw new Error("Invalid heading insertion");
        break;
      case "set_frontmatter":
        if (
          typeof operation.key !== "string" ||
          !operation.key.trim() ||
          ["__proto__", "constructor", "prototype"].includes(operation.key) ||
          !valid_json(operation.value)
        )
          throw new Error("Invalid frontmatter operation");
        break;
      case "rename_with_repair":
        if (
          proposal.target.kind !== "note" ||
          !valid_note_operation_path(proposal.target.note_path) ||
          !valid_note_operation_path(operation.to_path) ||
          operation.to_path === proposal.target.note_path ||
          proposal.operations.length !== 1
        )
          throw new Error("Invalid rename operation");
        break;
      default:
        throw new Error("Unknown edit operation");
    }
  }
  assert_no_overlap(base, proposal.operations);
  for (const hunk of proposal.hunks) {
    const operations = proposal.operations.filter(
      (operation) => operation.hunk_id === hunk.id,
    );
    const first = operations[0];
    if (!first) throw new Error("Review hunk has no operation");
    if (first.kind === "rename_with_repair") {
      if (
        hunk.header !== rename_hunk_header(first.to_path) ||
        hunk.lines.length !== 0
      )
        throw new Error("Rename review does not match operation");
      continue;
    }
    const expected = apply_to_base(base, operations);
    if (
      apply_proposal_hunks(proposal.base_content, [
        { ...hunk, selected: true },
      ]) !== expected
    )
      throw new Error("Review hunk does not match operation");
  }
}

function split_frontmatter(operations: EditOperation[]): {
  text: EditOperation[];
  frontmatter: FrontmatterOperation[];
} {
  const text: EditOperation[] = [];
  const frontmatter: FrontmatterOperation[] = [];
  for (const operation of operations) {
    if (operation.kind === "set_frontmatter") frontmatter.push(operation);
    else if (operation.kind !== "rename_with_repair") text.push(operation);
  }
  return { text, frontmatter };
}

function spans_overlap(a: Span, b: Span): boolean {
  return a.start === b.start || (a.start < b.end && b.start < a.end);
}

// Two properties of one note share an insertion point, so frontmatter
// operations overlap each other by key and overlap text edits by span.
function assert_no_overlap(base: string, operations: EditOperation[]): void {
  const { text, frontmatter } = split_frontmatter(operations);
  const text_spans = text
    .map((operation) => operation_span(base, operation))
    .sort((a, b) => a.start - b.start);
  const frontmatter_spans = frontmatter.map((operation) =>
    operation_span(base, operation),
  );
  const keys = new Set(frontmatter.map((operation) => operation.key));
  if (
    keys.size !== frontmatter.length ||
    text_spans.some((span, index) => {
      const next = text_spans[index + 1];
      return next !== undefined && spans_overlap(span, next);
    }) ||
    frontmatter_spans.some((property) =>
      text_spans.some((span) => spans_overlap(property, span)),
    )
  )
    throw new Error("Overlapping edit operations");
}

function apply_to_base(base: string, operations: EditOperation[]): string {
  const { text, frontmatter } = split_frontmatter(operations);
  return frontmatter.reduce(
    (content, operation) =>
      apply_spans(content, [operation_span(content, operation)]),
    apply_spans(
      base,
      text.map((operation) => operation_span(base, operation)),
    ),
  );
}

function valid_json(value: unknown): boolean {
  if (value === null || typeof value === "string" || typeof value === "boolean")
    return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(valid_json);
  if (
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype
  )
    return false;
  return Object.entries(value).every(
    ([key, item]) =>
      !["__proto__", "constructor", "prototype"].includes(key) &&
      valid_json(item),
  );
}

function parse_frontmatter(content: string) {
  const match = /^---\r?\n((?:[^\n]*\n)*?)---(?:\r?\n|$)/.exec(content);
  if (/^---\r?\n/.test(content) && !match)
    throw new Error("Unclosed frontmatter");
  const document = parseDocument(match?.[1] ?? "");
  if (
    document.errors.length ||
    (document.contents !== null && !isMap(document.contents))
  )
    throw new Error("Invalid frontmatter mapping");
  return { block: match?.[0] ?? "", source: match?.[1] ?? "", document };
}

// Undefined means that the property is absent.
function frontmatter_value(content: string, key: string): string | undefined {
  return property_value(parse_frontmatter(content).document, key);
}

function property_value(document: Document, key: string): string | undefined {
  const properties = (document.toJS() ?? {}) as Record<string, unknown>;
  return Object.hasOwn(properties, key)
    ? JSON.stringify(properties[key])
    : undefined;
}

function set_frontmatter_block(
  base: string,
  { key, value }: FrontmatterOperation,
): { before: string; after: string } {
  const { block: before, source, document } = parse_frontmatter(base);
  if (property_value(document, key) === JSON.stringify(value))
    return { before, after: before };
  const line_end = /\r?\n/.exec(base)?.[0] ?? "\n";
  const own_lines = replace_property_lines(
    source,
    document,
    { key, value },
    line_end,
  );
  document.set(key, value);
  const text =
    own_lines !== null && holds_same_properties(own_lines, document)
      ? own_lines
      : yaml_text(document, line_end);
  if (before === "")
    return { before, after: `---${line_end}${text}---${line_end}` };
  const source_start = before.indexOf("\n") + 1;
  return {
    before,
    after:
      before.slice(0, source_start) +
      text +
      before.slice(source_start + source.length),
  };
}

function yaml_text(document: Document, line_end: string): string {
  return document.toString({ lineWidth: 0 }).replace(/\r?\n/g, line_end);
}

// Null means that the property has no lines of its own, for example in a flow
// mapping, or that its lines are not valid without the others.
function replace_property_lines(
  source: string,
  document: Document,
  { key, value }: { key: string; value: unknown },
  line_end: string,
): string | null {
  const { contents } = document;
  const pair = isMap(contents)
    ? contents.items.find(
        (item) => isScalar(item.key) && item.key.value === key,
      )
    : undefined;
  if (!pair)
    return source + yaml_text(new Document({ [key]: value }), line_end);
  const key_start = isScalar(pair.key) ? pair.key.range?.[0] : undefined;
  const value_end = (
    pair.value as { range?: [number, number, number] | null } | null
  )?.range?.[1];
  if (key_start === undefined || value_end === undefined) return null;
  const start = source.lastIndexOf("\n", key_start - 1) + 1;
  const end =
    source[value_end - 1] === "\n"
      ? value_end
      : source.indexOf("\n", value_end) + 1;
  const property = parseDocument(source.slice(start, end));
  if (property.errors.length || !isMap(property.contents)) return null;
  property.set(key, value);
  return (
    source.slice(0, start) + yaml_text(property, line_end) + source.slice(end)
  );
}

function holds_same_properties(source: string, expected: Document): boolean {
  const document = parseDocument(source);
  return (
    document.errors.length === 0 &&
    JSON.stringify(document.toJS()) === JSON.stringify(expected.toJS())
  );
}

type HeadingPart = { value?: string; alt?: string | null; children?: unknown };

function heading_text(node: HeadingPart): string {
  if (Array.isArray(node.children))
    return (node.children as HeadingPart[]).map(heading_text).join("");
  return node.value ?? node.alt ?? "";
}

function without_heading_markers(line: string): string {
  return line
    .replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "")
    .replace(/^#{1,6}[ \t]+/, "");
}

// The Rust note tools use the same rule, so that an agent gets a true answer:
// tests/fixtures/heading_match_cases.json holds the cases of the two.
function find_heading(
  base: string,
  heading: string,
): { start: number; end: number } {
  const wanted = without_heading_markers(heading);
  // The parser drops a byte order mark and does not count it.
  const shift = base.startsWith("\ufeff") ? 1 : 0;
  const matches = heading_parser.parse(base).children.flatMap((node) => {
    const start = node.position?.start.offset;
    const end = node.position?.end.offset;
    if (node.type !== "heading" || start === undefined || end === undefined)
      return [];
    const span = { start: start + shift, end: end + shift };
    return heading_text(node) === wanted ||
      without_heading_markers(base.slice(span.start, span.end)) === wanted
      ? [span]
      : [];
  });
  const [match] = matches;
  if (match === undefined || matches.length > 1)
    throw new Error("Heading must resolve uniquely");
  return match;
}

function operation_span(base: string, operation: EditOperation): Span {
  const hunk_id = operation.hunk_id;
  switch (operation.kind) {
    case "replace_span":
      return { ...operation };
    case "insert_at_heading": {
      const { start, end } = find_heading(base, operation.heading);
      return {
        start,
        end,
        text: base.slice(start, end) + "\n" + operation.text,
        hunk_id,
      };
    }
    case "set_frontmatter": {
      const { before, after } = set_frontmatter_block(base, operation);
      let start = 0;
      while (
        start < Math.min(before.length, after.length) &&
        before[start] === after[start]
      )
        start++;
      let end = before.length;
      let next_end = after.length;
      while (
        end > start &&
        next_end > start &&
        before[end - 1] === after[next_end - 1]
      ) {
        end--;
        next_end--;
      }
      return { start, end, text: after.slice(start, next_end), hunk_id };
    }
    case "rename_with_repair":
      throw new Error("Rename requires the note mutation port");
  }
}

export function apply_edit_operations(
  proposal: Proposal,
  current: string,
): { content: string; conflict: OperationConflict | null } {
  validate_edit_operations(proposal);
  const base = proposal.base_content;
  if (base === undefined) throw new Error("Operation base content is missing");
  const selected = new Set(
    proposal.hunks.filter((hunk) => hunk.selected).map((hunk) => hunk.id),
  );
  const operations = (proposal.operations ?? []).filter((operation) =>
    selected.has(operation.hunk_id),
  );
  if (base === current)
    return { content: apply_to_base(base, operations), conflict: null };
  const { text, frontmatter } = split_frontmatter(operations);
  const spans: Span[] = [];
  for (const operation of text) {
    const span = operation_span(base, operation);
    const position = rebase_span(base, current, span);
    if (position === null)
      return {
        content: current,
        conflict: {
          hunk_id: span.hunk_id,
          start: span.start,
          end: span.end,
          reason: "The proposed span changed or no longer has a unique anchor.",
        },
      };
    spans.push({
      ...span,
      start: position,
      end: position + span.end - span.start,
    });
  }
  spans.sort((a, b) => b.start - a.start);
  let previous: Span | undefined;
  for (const span of spans) {
    if (
      previous &&
      (span.end > previous.start || span.start === previous.start)
    )
      return {
        content: current,
        conflict: { ...span, reason: "Rebased operation spans overlap." },
      };
    previous = span;
  }
  let content = apply_spans(current, spans);
  const is_other_note = !shares_text(base, current);
  for (const operation of frontmatter) {
    const { key, value } = operation;
    const current_value = frontmatter_value(current, key);
    if (current_value === JSON.stringify(value)) continue;
    if (is_other_note || current_value !== frontmatter_value(base, key)) {
      const { start, end, hunk_id } = operation_span(base, operation);
      return {
        content: current,
        conflict: {
          hunk_id,
          start,
          end,
          reason: is_other_note
            ? "The note has no line of the text that the draft was made for."
            : `The property "${key}" changed in the note.`,
        },
      };
    }
    content = apply_spans(content, [operation_span(content, operation)]);
  }
  return { content, conflict: null };
}

// A property has no anchor in the text, so this is what tells an edited note from
// a different note at the same path.
function shares_text(base: string, current: string): boolean {
  const text_lines = (content: string) =>
    content
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && line !== "---");
  const lines = text_lines(base);
  const current_lines = new Set(text_lines(current));
  return lines.length === 0 || lines.some((line) => current_lines.has(line));
}

function rebase_span(base: string, current: string, span: Span): number | null {
  let prefix = 0;
  while (
    prefix < Math.min(base.length, current.length) &&
    base[prefix] === current[prefix]
  )
    prefix++;
  let suffix = 0;
  while (
    suffix < Math.min(base.length, current.length) - prefix &&
    base[base.length - suffix - 1] === current[current.length - suffix - 1]
  )
    suffix++;
  if (span.end < prefix || (span.end === prefix && span.start < span.end))
    return span.start;
  if (
    span.start > base.length - suffix ||
    (span.start === base.length - suffix && span.start < span.end)
  )
    return current.length - base.length + span.start;
  if (span.start === span.end) return null;
  const old_lines = base.split("\n");
  const new_lines = current.split("\n");
  if (old_lines.length * new_lines.length > 1_000_000) return null;
  const first = base.slice(0, span.start).split("\n").length - 1;
  const last = base.slice(0, span.end - 1).split("\n").length;
  const block = old_lines.slice(first, last);
  const matches = new_lines.flatMap((_, index) =>
    block.every((line, offset) => new_lines[index + offset] === line)
      ? [index]
      : [],
  );
  const at = matches.length === 1 ? matches[0] : undefined;
  if (at === undefined) return null;
  const optimum = common_line_count(old_lines, new_lines);
  const through_candidate =
    common_line_count(old_lines.slice(0, first), new_lines.slice(0, at)) +
    block.length +
    common_line_count(
      old_lines.slice(last),
      new_lines.slice(at + block.length),
    );
  if (through_candidate !== optimum) return null;
  const without_candidate = common_line_count(old_lines, [
    ...new_lines.slice(0, at),
    ...new_lines.slice(at + block.length),
  ]);
  if (optimum - without_candidate !== block.length) return null;
  const before = old_lines
    .slice(0, first)
    .reduce((offset, line) => offset + line.length + 1, 0);
  const after = new_lines
    .slice(0, at)
    .reduce((offset, line) => offset + line.length + 1, 0);
  return after + span.start - before;
}

function apply_spans(content: string, spans: Span[]): string {
  for (const span of spans.sort((a, b) => b.start - a.start))
    content =
      content.slice(0, span.start) + span.text + content.slice(span.end);
  return content;
}

export function operation_hunks(
  base: string,
  operations: EditOperation[],
): ProposalHunk[] {
  return [...new Set(operations.map((operation) => operation.hunk_id))].map(
    (id) => {
      const group = operations.filter((operation) => operation.hunk_id === id);
      const rename = group.find(
        (operation) => operation.kind === "rename_with_repair",
      );
      if (rename?.kind === "rename_with_repair")
        return {
          id,
          header: rename_hunk_header(rename.to_path),
          selected: true,
          lines: [],
        };
      const next = apply_to_base(base, group);
      const old_lines = base.split("\n");
      const new_lines = next.split("\n");
      let start = 0;
      while (
        start < Math.min(old_lines.length, new_lines.length) &&
        old_lines[start] === new_lines[start]
      )
        start++;
      start = Math.max(0, start - 1);
      let end = old_lines.length;
      let next_end = new_lines.length;
      while (
        end > start + 1 &&
        next_end > start + 1 &&
        old_lines[end - 1] === new_lines[next_end - 1]
      ) {
        end--;
        next_end--;
      }
      return {
        id,
        header: `@@ -${String(start + 1)},${String(end - start)} +${String(start + 1)},${String(next_end - start)} @@`,
        selected: true,
        lines: [
          ...old_lines.slice(start, end).map((content, index) => ({
            kind: "del" as const,
            content,
            old_line: start + index + 1,
            new_line: null,
          })),
          ...new_lines.slice(start, next_end).map((content, index) => ({
            kind: "add" as const,
            content,
            old_line: null,
            new_line: start + index + 1,
          })),
        ],
      };
    },
  );
}

export function refresh_frontmatter_hunks(proposal: Proposal): Proposal {
  const { base_content, operations = [] } = proposal;
  if (base_content === undefined) return proposal;
  return {
    ...proposal,
    hunks: proposal.hunks.map((hunk) => {
      const own = operations.filter(
        (operation) => operation.hunk_id === hunk.id,
      );
      if (!own.some((operation) => operation.kind === "set_frontmatter"))
        return hunk;
      const [refreshed = hunk] = operation_hunks(base_content, own);
      return { ...hunk, ...refreshed, selected: hunk.selected };
    }),
  };
}

function common_line_count(left: string[], right: string[]): number {
  const row = new Uint32Array(right.length + 1);
  for (const line of left) {
    let diagonal = 0;
    for (let column = 1; column <= right.length; column++) {
      const previous = row[column] ?? 0;
      row[column] =
        line === right[column - 1]
          ? diagonal + 1
          : Math.max(row[column] ?? 0, row[column - 1] ?? 0);
      diagonal = previous;
    }
  }
  return row[right.length] ?? 0;
}

function utf16_boundary(content: string, offset: number): boolean {
  return !(
    offset > 0 &&
    offset < content.length &&
    content.charCodeAt(offset - 1) >= 0xd800 &&
    content.charCodeAt(offset - 1) <= 0xdbff &&
    content.charCodeAt(offset) >= 0xdc00 &&
    content.charCodeAt(offset) <= 0xdfff
  );
}
