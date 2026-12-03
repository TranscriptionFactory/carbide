export type NavigationHistory<T> = {
  entries: T[];
  index: number;
};

export type NavigationDirection = -1 | 1;

export const NAVIGATION_HISTORY_LIMIT = 100;

type IsSame<T> = (a: T, b: T) => boolean;

export function empty_navigation_history<T>(): NavigationHistory<T> {
  return { entries: [], index: -1 };
}

export function current_entry<T>(history: NavigationHistory<T>): T | null {
  return history.entries[history.index] ?? null;
}

export function record_visit<T>(
  history: NavigationHistory<T>,
  entry: T,
  is_same: IsSame<T>,
): NavigationHistory<T> {
  const current = current_entry(history);
  if (current !== null && is_same(current, entry)) return history;

  const kept = history.entries.slice(0, history.index + 1);
  const entries = [...kept, entry].slice(-NAVIGATION_HISTORY_LIMIT);
  return { entries, index: entries.length - 1 };
}

export function step_index<T>(
  history: NavigationHistory<T>,
  direction: NavigationDirection,
): number | null {
  const index = history.index + direction;
  return index >= 0 && index < history.entries.length ? index : null;
}

export function move_to<T>(
  history: NavigationHistory<T>,
  index: number,
): NavigationHistory<T> {
  if (index < 0 || index >= history.entries.length) return history;
  return { entries: history.entries, index };
}

function collapse_duplicate_at<T>(
  history: NavigationHistory<T>,
  index: number,
  is_same: IsSame<T>,
): NavigationHistory<T> {
  const before = history.entries[index - 1];
  const after = history.entries[index];
  if (before === undefined || after === undefined) return history;
  if (!is_same(before, after)) return history;

  return {
    entries: history.entries.filter((_, i) => i !== index),
    index: history.index >= index ? history.index - 1 : history.index,
  };
}

export function remove_entry<T>(
  history: NavigationHistory<T>,
  index: number,
  is_same: IsSame<T>,
): NavigationHistory<T> {
  if (index < 0 || index >= history.entries.length) return history;
  if (index === history.index) return history;

  const without: NavigationHistory<T> = {
    entries: history.entries.filter((_, i) => i !== index),
    index: history.index > index ? history.index - 1 : history.index,
  };
  return collapse_duplicate_at(without, index, is_same);
}
