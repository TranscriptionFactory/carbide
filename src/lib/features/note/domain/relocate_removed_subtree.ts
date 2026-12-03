import type { RemovedSubtree } from "$lib/features/note/state/note_store.svelte";
import type { NoteMeta } from "$lib/shared/types/note";
import { as_note_path } from "$lib/shared/types/ids";
import { note_name_from_path, rebase_path } from "$lib/shared/utils/path";

function relocate_note(note: NoteMeta, from: string, to: string): NoteMeta {
  const path = as_note_path(rebase_path(note.path, from, to));
  if (note.path !== from) return { ...note, id: path, path };
  const name = note_name_from_path(path);
  const has_custom_title = note.title && note.title !== note.name;
  return {
    ...note,
    id: path,
    path,
    name,
    title: has_custom_title ? note.title : name,
  };
}

export function relocate_removed_subtree(
  removed: RemovedSubtree,
  from: string,
  to: string,
): RemovedSubtree {
  const move = (path: string) => rebase_path(path, from, to);
  return {
    notes: removed.notes.map((note) => relocate_note(note, from, to)),
    files: removed.files.map((file) =>
      file.path === from
        ? { ...file, path: to, name: note_name_from_path(to) }
        : { ...file, path: move(file.path) },
    ),
    folder_paths: removed.folder_paths.map(move),
    starred_paths: removed.starred_paths.map(move),
  };
}
