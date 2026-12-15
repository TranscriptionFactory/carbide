export type SnippetSegment = { text: string; hit: boolean };

// Full-text search wraps each matched term in <b>…</b> markers. The snippet is
// note text, so it renders as text segments and never as HTML.
const HIT_MARKER = /<b>([\s\S]*?)<\/b>/g;

export function snippet_segments(snippet: string): SnippetSegment[] {
  const segments: SnippetSegment[] = [];
  let cursor = 0;
  for (const match of snippet.matchAll(HIT_MARKER)) {
    if (match.index > cursor) {
      segments.push({ text: snippet.slice(cursor, match.index), hit: false });
    }
    if (match[1]) segments.push({ text: match[1], hit: true });
    cursor = match.index + match[0].length;
  }
  if (cursor < snippet.length) {
    segments.push({ text: snippet.slice(cursor), hit: false });
  }
  return segments;
}
