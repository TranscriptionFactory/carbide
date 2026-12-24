import type { NoteMeta } from "$lib/shared/types/note";

function normalize(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

function without_extension(path: string): string {
  return path.replace(/\.[^./]+$/, "");
}

function file_name(path: string): string {
  return path.split("/").at(-1) ?? path;
}

const NAMES_OF_A_NOTE: ((note: NoteMeta) => string)[] = [
  (note) => note.path,
  (note) => without_extension(note.path),
  (note) => note.title,
  (note) => file_name(note.path),
  (note) => without_extension(file_name(note.path)),
];

export function find_mentioned_note(
  mention: string,
  candidates: NoteMeta[],
): NoteMeta | null {
  const exact = candidates.find((note) => note.path === mention);
  if (exact) return exact;
  const wanted = normalize(mention);
  for (const name_of of NAMES_OF_A_NOTE) {
    const note = candidates.find((n) => normalize(name_of(n)) === wanted);
    if (note) return note;
  }
  return null;
}
