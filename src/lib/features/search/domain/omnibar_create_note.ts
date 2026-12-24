import type { OmnibarItem } from "$lib/shared/types/search";
import type { NoteMeta } from "$lib/shared/types/note";

function without_extension(path: string): string {
  return path.replace(/\.md$/i, "");
}

function is_named(note: NoteMeta, wanted: string): boolean {
  return [note.title, note.name, note.path].some(
    (name) => without_extension(name).toLowerCase() === wanted,
  );
}

export function build_create_note_items(
  query: string,
  found: readonly OmnibarItem[],
  notes: readonly NoteMeta[],
): OmnibarItem[] {
  const title = query.trim();
  if (!title) return [];
  const wanted = title.toLowerCase();
  const exists =
    found.some((item) => item.kind === "note" && is_named(item.note, wanted)) ||
    notes.some((note) => is_named(note, wanted));
  return exists ? [] : [{ kind: "create_note", title }];
}
