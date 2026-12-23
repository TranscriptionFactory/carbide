import type { VaultId } from "$lib/shared/types/ids";
import type { Vault } from "$lib/shared/types/vault";
import { format_relative_time } from "$lib/shared/utils/relative_time";

export function clamp_vault_selection(index: number, total: number): number {
  if (total <= 0) {
    return -1;
  }
  if (index < 0) {
    return 0;
  }
  if (index >= total) {
    return total - 1;
  }
  return index;
}

export function initial_vault_selection(
  vaults: Vault[],
  current_vault_id: VaultId | null,
): number {
  const index = vaults.findIndex(
    (vault) => vault.id !== current_vault_id && is_vault_available(vault),
  );
  return Math.max(index, 0);
}

export function move_vault_selection(
  current: number,
  total: number,
  direction: 1 | -1,
): number {
  if (total <= 0) {
    return -1;
  }

  if (current < 0) {
    return direction === 1 ? 0 : total - 1;
  }

  return (current + direction + total) % total;
}

export function duplicate_vault_names(vaults: Vault[]): Set<string> {
  const name_counts = new Map<string, number>();
  for (const vault of vaults) {
    name_counts.set(vault.name, (name_counts.get(vault.name) ?? 0) + 1);
  }

  const duplicates = new Set<string>();
  for (const [name, count] of name_counts.entries()) {
    if (count > 1) {
      duplicates.add(name);
    }
  }
  return duplicates;
}

export function format_vault_path(
  path: string,
  vault_name: string,
  duplicate_names: Set<string>,
): string {
  if (duplicate_names.has(vault_name)) {
    return path;
  }
  const parts = path.split(/[/\\]/);
  if (parts.length > 3) {
    return `.../${parts.slice(-2).join("/")}`;
  }
  return path;
}

export function format_last_opened(vault: Vault, now: number): string {
  if (!vault.last_opened_at) {
    return "--";
  }
  return format_relative_time(vault.last_opened_at, now);
}

export function format_note_count(vault: Vault): string {
  if (typeof vault.note_count !== "number") {
    return "-- notes";
  }
  const suffix = vault.note_count === 1 ? "note" : "notes";
  return `${String(vault.note_count)} ${suffix}`;
}

export function is_vault_available(vault: Vault): boolean {
  return vault.is_available !== false;
}

export function vault_initial(name: string): string {
  return name.charAt(0).toUpperCase() || "?";
}
