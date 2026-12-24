export type SourceEditorMarkdownSyncInput = {
  content: string;
  applied_markdown: string | null;
  next_markdown: string;
};

export type SourceEditorMarkdownSyncState = {
  content: string;
  applied_markdown: string | null;
};

export function sync_source_editor_markdown(
  input: SourceEditorMarkdownSyncInput,
): SourceEditorMarkdownSyncState {
  if (input.next_markdown === input.content) {
    return { content: input.content, applied_markdown: input.next_markdown };
  }

  if (input.applied_markdown === input.next_markdown) {
    return {
      content: input.content,
      applied_markdown: input.applied_markdown,
    };
  }

  return {
    content: input.next_markdown,
    applied_markdown: input.next_markdown,
  };
}

export type TextChange = { from: number; to: number; insert: string };

export function compute_text_change(
  current: string,
  next: string,
): TextChange | null {
  if (current === next) return null;
  const max_prefix = Math.min(current.length, next.length);
  let prefix = 0;
  while (
    prefix < max_prefix &&
    current.charCodeAt(prefix) === next.charCodeAt(prefix)
  ) {
    prefix++;
  }
  const max_suffix = max_prefix - prefix;
  let suffix = 0;
  while (
    suffix < max_suffix &&
    current.charCodeAt(current.length - 1 - suffix) ===
      next.charCodeAt(next.length - 1 - suffix)
  ) {
    suffix++;
  }
  return {
    from: prefix,
    to: current.length - suffix,
    insert: next.slice(prefix, next.length - suffix),
  };
}

function apply_text_change(text: string, change: TextChange): string {
  return text.slice(0, change.from) + change.insert + text.slice(change.to);
}

function shift_text_change(change: TextChange, offset: number): TextChange {
  return { ...change, from: change.from + offset, to: change.to + offset };
}

function find_only_line(text: string, line: string): number | null {
  const lines = `\n${text}\n`;
  const at = lines.indexOf(`\n${line}\n`);
  if (at < 0 || lines.indexOf(`\n${line}\n`, at + 1) >= 0) return null;
  return at;
}

// Where the changed line of `base` stands in `next`, if it is there one time.
function locate_change(
  base: string,
  next: string,
  change: TextChange,
): TextChange | null {
  const line_from = base.slice(0, change.from).lastIndexOf("\n") + 1;
  const line_end = base.indexOf("\n", change.to);
  const line = base.slice(line_from, line_end < 0 ? base.length : line_end);
  if (find_only_line(base, line) === null) return null;
  const next_from = find_only_line(next, line);
  return next_from === null
    ? null
    : shift_text_change(change, next_from - line_from);
}

// Puts an edit that nobody saw yet into a text that another writer made from
// the same base. Where the two changed the same text, the typed text stays.
export function rebase_unpublished_edit(input: {
  base: string;
  local: string;
  next: string;
}): string {
  const { base, local, next } = input;
  const typed = compute_text_change(base, local);
  const other = compute_text_change(base, next);
  if (!typed) return next;
  if (!other) return local;
  if (typed.to < other.from) return apply_text_change(next, typed);
  if (other.to <= typed.from) {
    return apply_text_change(
      next,
      shift_text_change(typed, next.length - base.length),
    );
  }
  const located = locate_change(base, next, typed);
  return located ? apply_text_change(next, located) : local;
}
