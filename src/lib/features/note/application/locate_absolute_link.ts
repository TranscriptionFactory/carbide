import type { AbsoluteLinkTarget } from "$lib/features/note/domain/absolute_link_target";
import { filename_from_path } from "$lib/features/note/application/note_action_helpers";
import { is_linked_note_path } from "$lib/shared/types/note";
import type { VaultId } from "$lib/shared/types/ids";
import {
  is_path_same_or_descendant,
  parent_folder_path,
} from "$lib/shared/utils/path";

export type LinkLocation =
  | { kind: "vault"; path: string }
  | { kind: "outside"; path: string }
  | { kind: "missing"; path: string };

type VaultResolution = { vault_id: string; relative_path: string };

type LocateDeps = {
  vault: { id: VaultId; path: string };
  resolve_real_path: (path: string) => Promise<VaultResolution | null>;
  resolve_from_vault_root: (target: string) => Promise<string | null>;
  allow_new_note: boolean;
};

type RealPath =
  | { exists: false }
  | { exists: true; resolution: VaultResolution | null };

async function read_real_path(
  deps: LocateDeps,
  path: string,
): Promise<RealPath> {
  try {
    return { exists: true, resolution: await deps.resolve_real_path(path) };
  } catch {
    return { exists: false };
  }
}

async function exists_in_vault(
  deps: LocateDeps,
  path: string,
): Promise<boolean> {
  const real_path = path ? `${deps.vault.path}/${path}` : deps.vault.path;
  return (await read_real_path(deps, real_path)).exists;
}

async function find_existing_in_vault(
  deps: LocateDeps,
  candidates: string[],
): Promise<string | null> {
  for (const candidate of candidates) {
    if (is_linked_note_path(candidate)) return candidate;
    if (await exists_in_vault(deps, candidate)) return candidate;
  }
  return null;
}

function with_note_variant(path: string): string[] {
  if (path.toLowerCase().endsWith(".md")) return [path];
  return filename_from_path(path).includes(".")
    ? [path, `${path}.md`]
    : [`${path}.md`, path];
}

async function find_by_real_path(
  deps: LocateDeps,
  path: string,
): Promise<LinkLocation | null> {
  for (const candidate of with_note_variant(path)) {
    const real = await read_real_path(deps, candidate);
    if (!real.exists) continue;
    // The backend matches vault folders by plain text prefix, so a sibling
    // folder such as `/vaults/main2` also reports the vault `/vaults/main`.
    const in_vault =
      real.resolution?.vault_id === deps.vault.id &&
      (await exists_in_vault(deps, real.resolution.relative_path));
    return in_vault && real.resolution
      ? { kind: "vault", path: real.resolution.relative_path }
      : { kind: "outside", path: candidate };
  }
  return null;
}

async function can_make_note(deps: LocateDeps, path: string): Promise<boolean> {
  return (
    deps.allow_new_note &&
    path.toLowerCase().endsWith(".md") &&
    (await exists_in_vault(deps, parent_folder_path(path)))
  );
}

export async function locate_absolute_link(
  deps: LocateDeps,
  { path, suffix }: AbsoluteLinkTarget,
): Promise<LinkLocation> {
  const names_vault_path = is_path_same_or_descendant(path, deps.vault.path);
  const by_real_path = names_vault_path
    ? null
    : await find_by_real_path(deps, path);
  if (by_real_path?.kind === "vault") return by_real_path;

  const root_path = names_vault_path
    ? path.slice(deps.vault.path.length)
    : path;
  const resolved = await deps.resolve_from_vault_root(`${root_path}${suffix}`);
  const existing = await find_existing_in_vault(deps, [
    ...(resolved ? [resolved] : []),
    root_path.slice(1),
  ]);
  if (existing !== null) return { kind: "vault", path: existing };
  if (by_real_path) return by_real_path;
  if (resolved && (await can_make_note(deps, resolved))) {
    return { kind: "vault", path: resolved };
  }
  return { kind: "missing", path };
}
