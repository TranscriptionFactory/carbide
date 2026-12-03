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
