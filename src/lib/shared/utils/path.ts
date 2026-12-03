export function parent_folder_path(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
}

export function note_name_from_path(path: string): string {
  const last_slash = path.lastIndexOf("/");
  const filename = last_slash >= 0 ? path.slice(last_slash + 1) : path;
  return filename.endsWith(".md") ? filename.slice(0, -3) : filename;
}

export function normalize_path_key(path: string): string {
  return path.toLowerCase();
}

export function is_path_same_or_descendant(
  path: string,
  parent: string,
): boolean {
  if (!parent) {
    return false;
  }
  return path === parent || path.startsWith(`${parent}/`);
}

export function paths_equal_ignore_case(a: string, b: string): boolean {
  return normalize_path_key(a) === normalize_path_key(b);
}

export function rebase_path(path: string, from: string, to: string): string {
  return is_path_same_or_descendant(path, from)
    ? `${to}${path.slice(from.length)}`
    : path;
}
