export const MARKDOWN_HARD_BREAK = "\\\n";

export function insert_markdown_hard_break(input: {
  markdown: string;
  start: number;
  end: number;
}): { markdown: string; cursor_offset: number } {
  const prefix = input.markdown.slice(0, input.start);
  const suffix = input.markdown.slice(input.end);
  const markdown = `${prefix}${MARKDOWN_HARD_BREAK}${suffix}`;
  return {
    markdown,
    cursor_offset: input.start + MARKDOWN_HARD_BREAK.length,
  };
}
