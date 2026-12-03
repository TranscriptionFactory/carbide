import { describe, expect, it } from "vitest";
import {
  compute_active_heading_id,
  compute_heading_path,
  compute_pinned_headings,
  compute_visible_headings,
  find_section_index,
} from "$lib/features/outline";
import type { OutlineHeading } from "$lib/features/outline";

function heading(level: number, text: string, pos: number): OutlineHeading {
  return { id: `h-${String(level)}-${text}-${String(pos)}`, level, text, pos };
}

describe("compute_visible_headings", () => {
  const doc = [
    heading(1, "intro", 0),
    heading(2, "setup", 10),
    heading(3, "deps", 20),
    heading(2, "usage", 30),
    heading(1, "outro", 40),
  ];

  it("returns all headings when nothing is collapsed", () => {
    expect(compute_visible_headings(doc, new Set())).toEqual(doc);
  });

  it("hides descendants of a collapsed heading", () => {
    const visible = compute_visible_headings(doc, new Set([doc[1]!.id]));
    expect(visible.map((h) => h.text)).toEqual([
      "intro",
      "setup",
      "usage",
      "outro",
    ]);
  });

  it("hides entire subtree of a collapsed top-level heading", () => {
    const visible = compute_visible_headings(doc, new Set([doc[0]!.id]));
    expect(visible.map((h) => h.text)).toEqual(["intro", "outro"]);
  });

  it("keeps hidden children hidden when their parent is also collapsed", () => {
    const visible = compute_visible_headings(
      doc,
      new Set([doc[0]!.id, doc[1]!.id]),
    );
    expect(visible.map((h) => h.text)).toEqual(["intro", "outro"]);
  });

  it("resumes visibility at a sibling of equal level", () => {
    const visible = compute_visible_headings(doc, new Set([doc[2]!.id]));
    expect(visible).toEqual(doc);
  });
});

describe("compute_active_heading_id", () => {
  const doc = [heading(1, "a", 0), heading(2, "b", 10), heading(1, "c", 20)];
  const tops = [100, 500, 900];

  it("returns null when there are no headings", () => {
    expect(compute_active_heading_id([], [], 0, 1000)).toBeNull();
  });

  it("returns null when geometry is missing", () => {
    expect(compute_active_heading_id(doc, [], 0, 1000)).toBeNull();
  });

  it("falls back to the first heading before any is scrolled past", () => {
    expect(compute_active_heading_id(doc, tops, 0, 1000)).toBe(doc[0]!.id);
  });

  it("activates the last heading above the threshold", () => {
    expect(compute_active_heading_id(doc, tops, 450, 1000)).toBe(doc[1]!.id);
  });

  it("activates a heading within the 80px threshold band", () => {
    expect(compute_active_heading_id(doc, tops, 830, 1000)).toBe(doc[2]!.id);
  });

  it("activates the last heading when scrolled to the bottom", () => {
    expect(compute_active_heading_id(doc, tops, 999, 1000)).toBe(doc[2]!.id);
  });

  it("ignores the bottom rule when the container does not scroll", () => {
    expect(compute_active_heading_id(doc, tops, 0, 0)).toBe(doc[0]!.id);
  });
});

function id_at(list: OutlineHeading[], index: number): string {
  const found = list[index];
  if (!found) throw new Error(`no heading at index ${String(index)}`);
  return found.id;
}

describe("compute_heading_path", () => {
  const doc = [
    heading(1, "results", 0),
    heading(2, "method", 10),
    heading(3, "setup", 20),
    heading(2, "analysis", 30),
    heading(1, "discussion", 40),
  ];

  it.each([
    ["a top-level heading", 0, ["results"]],
    ["a nested heading", 2, ["results", "method", "setup"]],
    ["a sibling after a deeper section", 3, ["results", "analysis"]],
    ["a later top-level heading", 4, ["discussion"]],
  ])("returns the ancestor chain for %s", (_case, index, expected) => {
    const path = compute_heading_path(doc, id_at(doc, index));
    expect(path.map((h) => h.text)).toEqual(expected);
  });

  it("returns nothing without an active heading", () => {
    expect(compute_heading_path(doc, null)).toEqual([]);
  });

  it("returns nothing for an unknown active id", () => {
    expect(compute_heading_path(doc, "missing")).toEqual([]);
  });

  it("keeps skipped levels as direct parents", () => {
    const skipped = [heading(1, "top", 0), heading(4, "deep", 5)];
    const path = compute_heading_path(skipped, id_at(skipped, 1));
    expect(path.map((h) => h.level)).toEqual([1, 4]);
  });

  it("starts at the first heading when it is deeper than H1", () => {
    const no_h1 = [heading(2, "first", 0), heading(3, "child", 5)];
    const path = compute_heading_path(no_h1, id_at(no_h1, 1));
    expect(path.map((h) => h.text)).toEqual(["first", "child"]);
  });

  it("resolves duplicate texts by id, not by text", () => {
    const dup = [
      heading(1, "part", 0),
      heading(2, "notes", 5),
      heading(1, "part", 10),
      heading(2, "notes", 15),
    ];
    const path = compute_heading_path(dup, id_at(dup, 3));
    expect(path.map((h) => h.id)).toEqual([id_at(dup, 2), id_at(dup, 3)]);
  });

  it("ignores an earlier deeper heading from a closed section", () => {
    const doc2 = [
      heading(1, "a", 0),
      heading(3, "a-deep", 5),
      heading(2, "b", 10),
    ];
    const path = compute_heading_path(doc2, id_at(doc2, 2));
    expect(path.map((h) => h.text)).toEqual(["a", "b"]);
  });
});

describe("find_section_index", () => {
  const tops = [0, 100, 200];

  it.each([
    ["before any heading has scrolled past", 0, -1],
    ["once the first heading is above the top", 50, 0],
    ["while a heading sits exactly at the top", 100, 0],
    ["after the last heading", 500, 2],
  ])("finds the section %s", (_case, scroll_top, expected) => {
    expect(find_section_index(tops, scroll_top)).toBe(expected);
  });

  it("finds no section without measured tops", () => {
    expect(find_section_index([], 500)).toBe(-1);
  });
});

describe("compute_pinned_headings", () => {
  const doc = [
    heading(1, "h1", 0),
    heading(2, "h2", 1),
    heading(3, "h3", 2),
    heading(4, "h4", 3),
    heading(2, "other", 4),
  ];

  it("pins nothing without a section", () => {
    expect(compute_pinned_headings(doc, -1, 3)).toEqual([]);
  });

  it.each([
    ["the path of the section heading", 1, ["h1", "h2"]],
    ["only the deepest three levels", 3, ["h2", "h3", "h4"]],
    ["no closed sibling section", 4, ["h1", "other"]],
  ])("pins %s", (_case, section_index, expected) => {
    const pinned = compute_pinned_headings(doc, section_index, 3);
    expect(pinned.map((h) => h.text)).toEqual(expected);
  });
});
