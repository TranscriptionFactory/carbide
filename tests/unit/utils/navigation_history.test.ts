import { describe, expect, it } from "vitest";
import {
  NAVIGATION_HISTORY_LIMIT,
  current_entry,
  empty_navigation_history,
  move_to,
  record_visit,
  remove_entry,
  step_index,
  type NavigationHistory,
} from "$lib/shared/utils/navigation_history";

const is_same = (a: string, b: string) => a === b;

function visited(...entries: string[]): NavigationHistory<string> {
  return entries.reduce(
    (history, entry) => record_visit(history, entry, is_same),
    empty_navigation_history<string>(),
  );
}

describe("record_visit", () => {
  it("starts empty with nothing current", () => {
    const history = empty_navigation_history<string>();
    expect(current_entry(history)).toBeNull();
    expect(step_index(history, -1)).toBeNull();
    expect(step_index(history, 1)).toBeNull();
  });

  it("pushes each visit and points at the newest", () => {
    expect(visited("a", "b", "c")).toEqual({
      entries: ["a", "b", "c"],
      index: 2,
    });
  });

  it("collapses a consecutive duplicate", () => {
    const history = visited("a", "b");
    expect(record_visit(history, "b", is_same)).toBe(history);
  });

  it("keeps a revisit that is not consecutive", () => {
    expect(visited("a", "b", "a").entries).toEqual(["a", "b", "a"]);
  });

  it("truncates forward entries when visiting after going back", () => {
    const back = move_to(visited("a", "b", "c"), 0);
    expect(record_visit(back, "d", is_same)).toEqual({
      entries: ["a", "d"],
      index: 1,
    });
  });

  it("leaves forward entries alone when the visit equals the cursor entry", () => {
    const back = move_to(visited("a", "b", "c"), 1);
    expect(record_visit(back, "b", is_same)).toBe(back);
  });

  it("caps the stack by dropping the oldest entries", () => {
    const names = Array.from(
      { length: NAVIGATION_HISTORY_LIMIT + 5 },
      (_, i) => `n${String(i)}`,
    );
    const history = visited(...names);
    expect(history.entries).toHaveLength(NAVIGATION_HISTORY_LIMIT);
    expect(history.entries[0]).toBe("n5");
    expect(history.index).toBe(NAVIGATION_HISTORY_LIMIT - 1);
    expect(current_entry(history)).toBe(names.at(-1));
  });
});

describe("step_index and move_to", () => {
  it("steps back and forward inside the stack only", () => {
    const history = visited("a", "b", "c");
    expect(step_index(history, -1)).toBe(1);
    expect(step_index(history, 1)).toBeNull();
    expect(step_index(move_to(history, 0), -1)).toBeNull();
    expect(step_index(move_to(history, 0), 1)).toBe(1);
  });

  it("moves the cursor without changing the entries", () => {
    const history = visited("a", "b", "c");
    const moved = move_to(history, 0);
    expect(moved.entries).toBe(history.entries);
    expect(current_entry(moved)).toBe("a");
  });

  it("ignores an out-of-range cursor", () => {
    const history = visited("a", "b");
    expect(move_to(history, 2)).toBe(history);
    expect(move_to(history, -1)).toBe(history);
  });
});

describe("remove_entry", () => {
  it("removes an entry behind the cursor and keeps the cursor on its entry", () => {
    const history = remove_entry(visited("a", "b", "c"), 0, is_same);
    expect(history).toEqual({ entries: ["b", "c"], index: 1 });
  });

  it("removes an entry ahead of the cursor", () => {
    const back = move_to(visited("a", "b", "c"), 0);
    expect(remove_entry(back, 1, is_same)).toEqual({
      entries: ["a", "c"],
      index: 0,
    });
  });

  it("collapses the duplicates a removal makes adjacent", () => {
    const history = remove_entry(visited("a", "b", "a"), 1, is_same);
    expect(history).toEqual({ entries: ["a"], index: 0 });
  });

  it("collapses adjacent duplicates ahead of the cursor", () => {
    const back = move_to(visited("a", "b", "a"), 0);
    expect(remove_entry(back, 1, is_same)).toEqual({
      entries: ["a"],
      index: 0,
    });
  });

  it("never removes the current entry or an out-of-range one", () => {
    const history = visited("a", "b");
    expect(remove_entry(history, 1, is_same)).toBe(history);
    expect(remove_entry(history, 5, is_same)).toBe(history);
  });
});
