import type { TrashListEntry } from "$lib/features/note/types/trash";

const DAY_MS = 24 * 60 * 60 * 1000;

export type NoteCopies = {
  path: string;
  copies: TrashListEntry[];
};

export type TrashGroups = {
  deleted: TrashListEntry[];
  copies: NoteCopies[];
};

export function group_trash(entries: readonly TrashListEntry[]): TrashGroups {
  const copies = new Map<string, TrashListEntry[]>();
  for (const entry of entries) {
    if (!entry.is_copy) continue;
    const of_note = copies.get(entry.original_path) ?? [];
    copies.set(entry.original_path, [...of_note, entry]);
  }
  return {
    deleted: entries.filter((entry) => !entry.is_copy),
    copies: [...copies].map(([path, of_note]) => ({ path, copies: of_note })),
  };
}

export function days_left_label(expires_at_ms: number, now_ms: number): string {
  const days = Math.ceil((expires_at_ms - now_ms) / DAY_MS);
  if (days <= 0) return "Removed soon";
  return days === 1 ? "1 day left" : `${String(days)} days left`;
}
