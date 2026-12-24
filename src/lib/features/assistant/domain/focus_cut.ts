import type { CharWindow } from "$lib/features/assistant/domain/context_window";
import {
  take_start,
  text_cost,
} from "$lib/features/assistant/domain/text_cost";

const GAP_MARKER = "\n…[text left out]\n";

function is_low_surrogate(text: string, index: number): boolean {
  const code = text.charCodeAt(index);
  return code >= 0xdc00 && code <= 0xdfff;
}

// A window that starts or ends inside an emoji gets smaller by that half.
function on_code_points(text: string, window: CharWindow): CharWindow {
  const start = Math.max(0, window.start);
  const end = Math.min(text.length, window.end);
  return {
    start: is_low_surrogate(text, start) ? start + 1 : start,
    end: is_low_surrogate(text, end) ? end - 1 : end,
  };
}

// A gap that is not longer than its marker stays in the text.
function merge(text: string, windows: CharWindow[]): CharWindow[] {
  const merged: CharWindow[] = [];
  for (const window of windows
    .map((entry) => on_code_points(text, entry))
    .sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && window.start - last.end <= GAP_MARKER.length) {
      last.end = Math.max(last.end, window.end);
    } else {
      merged.push({ ...window });
    }
  }
  return merged;
}

function render(text: string, windows: CharWindow[]): string {
  const parts = merge(text, windows);
  const first = parts[0];
  const last = parts.at(-1);
  if (!first || !last) return "";
  return [
    first.start > 0 ? GAP_MARKER : "",
    parts.map(({ start, end }) => text.slice(start, end)).join(GAP_MARKER),
    last.end < text.length ? GAP_MARKER : "",
  ].join("");
}

// A window in the middle of the text adds a marker on each side.
function start_that_fits(
  text: string,
  { start, end }: CharWindow,
  room: number,
): CharWindow | null {
  const kept = take_start(
    text.slice(start, end),
    room - 2 * GAP_MARKER.length,
  ).length;
  return kept > GAP_MARKER.length ? { start, end: start + kept } : null;
}

function windows_that_fit(
  text: string,
  focus: CharWindow[],
  max_cost: number,
): CharWindow[] {
  const kept: CharWindow[] = [];
  for (const window of focus) {
    if (text_cost(render(text, [...kept, window])) <= max_cost) {
      kept.push(window);
      continue;
    }
    const room = max_cost - text_cost(render(text, kept));
    const start = start_that_fits(text, window, room);
    if (start) kept.push(start);
  }
  return kept;
}

function grow(
  text: string,
  [first, ...others]: CharWindow[],
  max_cost: number,
): string {
  if (!first) return "";
  const grown_by = (radius: number) =>
    render(text, [
      { start: first.start - radius, end: first.end + radius },
      ...others,
    ]);
  let fits = 0;
  let too_large = Math.min(text.length, max_cost) + 1;
  while (too_large - fits > 1) {
    const radius = Math.floor((fits + too_large) / 2);
    if (text_cost(grown_by(radius)) <= max_cost) fits = radius;
    else too_large = radius;
  }
  return grown_by(fits);
}

// Keeps each focus that has room, the most important first, and the start of one
// that is too long. The rest of the budget goes to the text around the first.
export function cut_around_focus(
  text: string,
  focus: CharWindow[],
  max_cost: number,
): string {
  return grow(text, windows_that_fit(text, focus, max_cost), max_cost);
}
