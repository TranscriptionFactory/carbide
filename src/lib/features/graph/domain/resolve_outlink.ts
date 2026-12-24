import type { LocalOutlink } from "$lib/features/links";
import { decode_href } from "$lib/shared/utils/decode_href";
import { parent_folder_path } from "$lib/shared/utils/path";

export type NoteLookup = {
  paths: Set<string>;
  path_by_name: Map<string, string>;
};

export function create_note_lookup(note_paths: Iterable<string>): NoteLookup {
  const paths = new Set(note_paths);
  const path_by_name = new Map<string, string>();
  for (const path of paths) {
    const name = path.slice(path.lastIndexOf("/") + 1);
    for (const key of [name, name.replace(/\.md$/, "")]) {
      if (!path_by_name.has(key)) path_by_name.set(key, path);
    }
  }
  return { paths, path_by_name };
}

function join_path(folder: string, target: string): string | null {
  const segments = folder ? folder.split("/") : [];
  for (const segment of target.split("/")) {
    if (segment === "..") {
      if (segments.pop() === undefined) return null;
    } else if (segment && segment !== ".") {
      segments.push(segment);
    }
  }
  return segments.join("/");
}

// `LinkResolver` in `search/link_rewrite.rs` has the same order: the folder of the
// note before the vault root for a Markdown link, and only `./` and `../` relative
// for a wiki link. A name with no such path is the first note with that name.
export function resolve_outlink(
  source_path: string,
  { target: raw_target, source }: LocalOutlink,
  { paths, path_by_name }: NoteLookup,
): string | null {
  const target =
    source === "markdown"
      ? (decode_href(raw_target).split("?")[0] ?? "")
      : raw_target;
  const note_folder = parent_folder_path(source_path);
  const is_dotted = /^\.\.?\//.test(target);
  const folders = is_dotted
    ? [note_folder]
    : source === "markdown" && !target.startsWith("/")
      ? [note_folder, ""]
      : [""];

  for (const folder of folders) {
    const path = join_path(folder, target);
    if (path === null) continue;
    if (paths.has(path)) return path;
    if (paths.has(`${path}.md`)) return `${path}.md`;
  }
  return path_by_name.get(target) ?? null;
}
