import { describe, expect, it } from "vitest";
import {
  days_left_label,
  group_trash,
} from "$lib/features/note/domain/trash_groups";
import type { TrashListEntry } from "$lib/features/note";

const DAY_MS = 24 * 60 * 60 * 1000;

function entry(
  trash_id: string,
  original_path: string,
  is_copy: boolean,
): TrashListEntry {
  return {
    trash_id,
    original_path,
    is_copy,
    is_dir: false,
    deleted_at_ms: 0,
    expires_at_ms: 7 * DAY_MS,
  };
}

describe("trash groups", () => {
  it("keeps deleted notes apart and puts the copies of one note together in order", () => {
    const groups = group_trash([
      entry("5", "a.md", true),
      entry("4", "a.md", false),
      entry("3", "docs/a.md", true),
      entry("2", "a.md", true),
      entry("1", "b.md", false),
    ]);

    expect(groups.deleted.map((item) => item.trash_id)).toEqual(["4", "1"]);
    expect(
      groups.copies.map(({ path, copies }) => [
        path,
        copies.map((copy) => copy.trash_id),
      ]),
    ).toEqual([
      ["a.md", ["5", "2"]],
      ["docs/a.md", ["3"]],
    ]);
  });
});

describe("days left", () => {
  it.each([
    [7 * DAY_MS, "7 days left"],
    [DAY_MS + 1, "2 days left"],
    [DAY_MS, "1 day left"],
    [1, "1 day left"],
    [0, "Removed soon"],
    [-DAY_MS, "Removed soon"],
  ])("%d ms before the end reads %s", (rest_ms, label) => {
    expect(days_left_label(1000 + rest_ms, 1000)).toBe(label);
  });
});
