import type { OutlineHeading } from "../types/outline";

export function compute_visible_headings(
  headings: OutlineHeading[],
  collapsed_ids: ReadonlySet<string>,
): OutlineHeading[] {
  const result: OutlineHeading[] = [];
  const skip_below_level: number[] = [];

  for (const heading of headings) {
    while (
      skip_below_level.length > 0 &&
      heading.level <= (skip_below_level[skip_below_level.length - 1] ?? 0)
    ) {
      skip_below_level.pop();
    }

    if (skip_below_level.length > 0) continue;

    result.push(heading);

    if (collapsed_ids.has(heading.id)) {
      skip_below_level.push(heading.level);
    }
  }

  return result;
}

export function compute_active_heading_id(
  headings: OutlineHeading[],
  heading_tops: number[],
  scroll_top: number,
  max_scroll: number,
): string | null {
  if (headings.length === 0 || heading_tops.length === 0) return null;

  const threshold = scroll_top + 80;
  let last_id: string | null = null;

  for (let i = 0; i < headings.length && i < heading_tops.length; i++) {
    const top = heading_tops[i];
    const h = headings[i];
    if (top === undefined || !h) break;
    if (top <= threshold) {
      last_id = h.id;
    } else {
      break;
    }
  }

  if (max_scroll > 0 && scroll_top >= max_scroll - 2) {
    const last_heading = headings[headings.length - 1];
    if (last_heading) {
      last_id = last_heading.id;
    }
  }

  return last_id ?? headings[0]?.id ?? null;
}

export function compute_heading_path(
  headings: OutlineHeading[],
  active_heading_id: string | null,
): OutlineHeading[] {
  const active_index = headings.findIndex((h) => h.id === active_heading_id);
  if (active_index < 0) return [];

  const path: OutlineHeading[] = [];
  let ceiling = Number.POSITIVE_INFINITY;
  for (let i = active_index; i >= 0; i--) {
    const heading = headings[i];
    if (!heading || heading.level >= ceiling) continue;
    path.unshift(heading);
    ceiling = heading.level;
  }
  return path;
}

export function find_section_index(
  heading_tops: number[],
  scroll_top: number,
): number {
  let section_index = -1;
  for (let i = 0; i < heading_tops.length; i++) {
    const top = heading_tops[i];
    if (top === undefined || top >= scroll_top) break;
    section_index = i;
  }
  return section_index;
}

export function compute_pinned_headings(
  headings: OutlineHeading[],
  section_index: number,
  max_lines: number,
): OutlineHeading[] {
  const section = headings[section_index];
  if (!section) return [];
  return compute_heading_path(headings, section.id).slice(-max_lines);
}
