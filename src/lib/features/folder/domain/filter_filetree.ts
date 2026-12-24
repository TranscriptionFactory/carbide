import type { NoteMeta } from "$lib/shared/types/note";
import type { FileMeta, FlatTreeNode } from "$lib/shared/types/filetree";
import { as_note_path } from "$lib/shared/types/ids";
import { fuzzy_score } from "$lib/shared/utils/fuzzy_score";
import { note_name_from_path } from "$lib/shared/utils/path";
import { flatten_filetree } from "$lib/features/folder/domain/flatten_filetree";

type FilterInput = {
  query: string;
  notes: NoteMeta[];
  files: FileMeta[];
  // Also files of folders that the tree did not load.
  indexed_paths: string[];
  collapsed_paths: ReadonlySet<string>;
  show_hidden_files: boolean;
};

const file_name = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function indexed_note(path: string): NoteMeta {
  const name = note_name_from_path(path);
  return {
    id: as_note_path(path),
    path: as_note_path(path),
    name,
    title: name,
    blurb: "",
    mtime_ms: 0,
    ctime_ms: 0,
    size_bytes: 0,
    file_type: null,
  };
}

function indexed_file(path: string): FileMeta {
  const name = file_name(path);
  const dot = name.lastIndexOf(".");
  return {
    path,
    name,
    extension: dot < 0 ? "" : name.slice(dot + 1).toLowerCase(),
    size_bytes: 0,
    mtime_ms: 0,
  };
}

function ancestor_paths(paths: string[]): Set<string> {
  const ancestors = new Set<string>();
  for (const path of paths) {
    let end = path.lastIndexOf("/");
    while (end > 0 && !ancestors.has(path.slice(0, end))) {
      ancestors.add(path.slice(0, end));
      end = path.lastIndexOf("/", end - 1);
    }
  }
  return ancestors;
}

// The rows of each file whose name matches, below its open folders.
export function filter_filetree({
  query,
  notes,
  files,
  indexed_paths,
  collapsed_paths,
  show_hidden_files,
}: FilterInput): FlatTreeNode[] {
  const matches = ({ path }: { path: string }) =>
    fuzzy_score(query, file_name(path)) !== null;
  const loaded = new Set(
    [...notes, ...files].map(({ path }) => path as string),
  );
  const not_loaded = indexed_paths.filter(
    (path) => !loaded.has(path) && matches({ path }),
  );
  const matched_notes = [
    ...notes.filter(matches),
    ...not_loaded.filter((path) => path.endsWith(".md")).map(indexed_note),
  ];
  const matched_files = [
    ...files.filter(matches),
    ...not_loaded.filter((path) => !path.endsWith(".md")).map(indexed_file),
  ];
  const expanded_paths = ancestor_paths(
    [...matched_notes, ...matched_files].map(({ path }) => path),
  );
  for (const path of collapsed_paths) expanded_paths.delete(path);

  return flatten_filetree({
    notes: matched_notes,
    files: matched_files,
    folder_paths: [],
    expanded_paths,
    load_states: new Map(),
    error_messages: new Map(),
    show_hidden_files,
    pagination: new Map(),
  });
}
