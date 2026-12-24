import type { Tab } from "$lib/features/tab";
import type { OpenNoteState } from "$lib/shared/types/editor";

const SHOWN_TITLES = 3;

export function unsaved_file_titles(
  dirty_tabs: Tab[],
  open_note: OpenNoteState | null,
): string[] {
  const titles = new Map<string, string>();
  for (const tab of dirty_tabs) {
    titles.set(tab.kind === "note" ? tab.note_path : tab.id, tab.title);
  }
  if (open_note?.is_dirty && !titles.has(open_note.meta.path)) {
    titles.set(open_note.meta.path, open_note.meta.title);
  }
  return [...titles.values()];
}

export function describe_unsaved_files(titles: string[]): string {
  const [first] = titles;
  if (first === undefined) return "Some files have unsaved changes.";
  if (titles.length === 1) return `"${first}" has unsaved changes.`;

  const shown = titles.slice(0, SHOWN_TITLES).map((title) => `"${title}"`);
  const hidden = titles.length - shown.length;
  const names =
    hidden > 0
      ? `${shown.join(", ")} and ${String(hidden)} more`
      : `${shown.slice(0, -1).join(", ")} and ${shown.at(-1) ?? ""}`;
  return `${String(titles.length)} files have unsaved changes: ${names}.`;
}
