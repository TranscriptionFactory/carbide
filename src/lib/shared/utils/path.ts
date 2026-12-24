export function parent_folder_path(path: string): string {
  const i = path.lastIndexOf("/");
  return i >= 0 ? path.slice(0, i) : "";
}

export function note_name_from_path(path: string): string {
  const last_slash = path.lastIndexOf("/");
  const filename = last_slash >= 0 ? path.slice(last_slash + 1) : path;
  return filename.endsWith(".md") ? filename.slice(0, -3) : filename;
}

export function entry_name_error(name: string): string | null {
  const trimmed = name.trim();
  if (trimmed.length === 0) return "Name cannot be empty";
  if (trimmed.includes("/")) return "Name cannot contain /";
  if (trimmed === "." || trimmed === "..") return "Name is not allowed";
  return null;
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

export type PathMove = { from: string; to: string };

// The moves happened together, so a path takes one move only.
export function path_after_moves(
  path: string,
  moves: readonly PathMove[],
): string {
  const key = normalize_path_key(path);
  const move = moves.find(({ from }) =>
    is_path_same_or_descendant(key, normalize_path_key(from)),
  );
  return move ? `${move.to}${path.slice(move.from.length)}` : path;
}

export function rebase_path(path: string, from: string, to: string): string {
  return is_path_same_or_descendant(path, from)
    ? `${to}${path.slice(from.length)}`
    : path;
}
