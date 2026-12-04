import type { Pane, Tab } from "$lib/features/tab/types/tab";
import { can_open_in_secondary } from "$lib/features/tab/state/tab_store.svelte";

// Shared by both tab strips: a drag starts in one strip and drops in either.
export const tab_drag = $state<{ tab: Tab | null }>({ tab: null });

export function can_drop_on(target_pane: Pane, target: Tab | null): boolean {
  const source = tab_drag.tab;
  if (!source) return false;
  if (source.pane !== target_pane) return can_open_in_secondary(source);
  return target !== null && target.is_pinned === source.is_pinned;
}
