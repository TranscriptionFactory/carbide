import type { RetrievedNote } from "$lib/features/assistant/types/retrieval";
import {
  extract_line_range,
  type CharWindow,
} from "$lib/features/assistant/domain/context_window";

const MIN_SECTION_SLICE_CHARS = 20;
const SECTION_SEPARATOR = "\n\n";

type LineRange = RetrievedNote["sections"][number];

// `offset` is where the piece starts in the joined text.
type Piece = { lines: LineRange; text: string; offset: number };

function section_pieces(note: RetrievedNote): Piece[] {
  const pieces: Piece[] = [];
  let offset = 0;
  for (const lines of note.sections) {
    const text = extract_line_range(
      note.markdown,
      lines.start_line,
      lines.end_line,
    );
    if (text.trim() === "") continue;
    pieces.push({ lines, text, offset });
    offset += text.length + SECTION_SEPARATOR.length;
  }
  return pieces;
}

function whole_note(markdown: string): Piece {
  return {
    lines: { start_line: 0, end_line: markdown.split("\n").length - 1 },
    text: markdown,
    offset: 0,
  };
}

function holds(piece: Piece, lines: LineRange): boolean {
  return (
    piece.lines.start_line <= lines.start_line &&
    lines.end_line <= piece.lines.end_line
  );
}

function window_of(piece: Piece, lines: LineRange): CharWindow {
  const first = lines.start_line - piece.lines.start_line;
  const last = lines.end_line - piece.lines.start_line;
  const all = piece.text.split("\n");
  const before = all.slice(0, first).join("\n").length + (first > 0 ? 1 : 0);
  const start = piece.offset + before;
  return { start, end: start + all.slice(first, last + 1).join("\n").length };
}

// The sections keep their order, the best one first. Each gives its matched
// lines, or all of its lines if the search named none. The headings come last.
function focus_of(pieces: Piece[], matched_lines: LineRange[]): CharWindow[] {
  const matches = new Map<Piece, CharWindow[]>();
  for (const lines of matched_lines) {
    const piece = pieces.find((candidate) => holds(candidate, lines));
    if (!piece) continue;
    matches.set(piece, [
      ...(matches.get(piece) ?? []),
      window_of(piece, lines),
    ]);
  }
  if (matches.size === 0) return [];
  const headings = [...matches.keys()].map((piece) =>
    window_of(piece, { ...piece.lines, end_line: piece.lines.start_line }),
  );
  return [
    ...pieces.flatMap(
      (piece) => matches.get(piece) ?? [window_of(piece, piece.lines)],
    ),
    ...headings,
  ];
}

// Tiny slices fall back to the whole note so a heading-only match still carries
// useful context when the assembler has room for it.
export function matched_note_text(note: RetrievedNote): {
  text: string;
  focus: CharWindow[];
} {
  const sections = section_pieces(note);
  const joined = sections.map((piece) => piece.text).join(SECTION_SEPARATOR);
  const has_sections = joined.trim().length >= MIN_SECTION_SLICE_CHARS;
  return {
    text: has_sections ? joined : note.markdown,
    focus: focus_of(
      has_sections ? sections : [whole_note(note.markdown)],
      note.matched_lines,
    ),
  };
}
