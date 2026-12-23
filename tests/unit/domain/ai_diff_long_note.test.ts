import { describe, expect, it } from "vitest";
import {
  create_ai_draft_diff,
  diff_lines,
} from "$lib/features/ai/domain/ai_diff";
import type { ProposalLine } from "$lib/features/assistant";

function numbered_lines(count: number): string[] {
  return Array.from({ length: count }, (_, index) =>
    index % 2 === 0 ? `line ${String(index)}` : "",
  );
}

function side(lines: ProposalLine[], dropped: "add" | "del"): string[] {
  return lines
    .filter((line) => line.kind !== dropped)
    .map((line) => line.content);
}

function common_line_count(left: string[], right: string[]): number {
  let row = right.map(() => 0);
  for (const line of left) {
    const next: number[] = [];
    right.forEach((other, index) => {
      const diagonal = index === 0 ? 0 : (row[index - 1] ?? 0);
      const longest = Math.max(row[index] ?? 0, next[index - 1] ?? 0);
      next.push(line === other ? diagonal + 1 : longest);
    });
    row = next;
  }
  return row.at(-1) ?? 0;
}

function random_source(seed: number): (limit: number) => number {
  let state = seed;
  return (limit) => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return Math.floor((state / 2147483648) * limit);
  };
}

describe("diff of a long note", () => {
  // A full comparison table of these notes holds 64 million cells, which
  // takes seconds; the time limit separates that from work that follows the
  // size of the change.
  it.each([
    ["one changed line", [4_000]],
    ["changes at the start and at the end", [0, 7_998]],
    ["changes spread over the note", [0, 2_000, 4_000, 6_000, 7_998]],
  ])(
    "finds %s without a comparison of all line pairs",
    (_case, changed) => {
      const original = numbered_lines(8_000);
      const revised = original.map((line, index) =>
        changed.includes(index) ? `${line} changed` : line,
      );

      const diff = create_ai_draft_diff({
        original_text: original.join("\n"),
        draft_text: revised.join("\n"),
        target: "full_note",
      });

      expect(diff.additions).toBe(changed.length);
      expect(diff.deletions).toBe(changed.length);
      expect(diff.hunks).toHaveLength(changed.length);
    },
    1_000,
  );

  it("finds a full rewrite without a comparison of all line pairs", () => {
    const original = numbered_lines(8_000);
    const revised = original.map((line) => (line ? `new ${line}` : line));

    const lines = diff_lines(original, revised);

    expect(lines.filter((line) => line.kind === "context")).toHaveLength(4_000);
  }, 1_000);
});

describe("diff_lines", () => {
  it("rebuilds both texts with the fewest changed lines, for random edits", () => {
    const random = random_source(7);
    const text = () =>
      Array.from({ length: random(12) }, () => "abcd".charAt(random(4)));

    for (let round = 0; round < 2_000; round += 1) {
      const original = text();
      const revised = text();
      const lines = diff_lines(original, revised);

      expect(side(lines, "add")).toEqual(original);
      expect(side(lines, "del")).toEqual(revised);
      expect(lines.filter((line) => line.kind === "context").length).toBe(
        common_line_count(original, revised),
      );
    }
  });

  it("numbers each line and puts removed lines before added lines", () => {
    expect(diff_lines(["a", "b", "c", "d"], ["a", "B", "C", "d"])).toEqual([
      { kind: "context", content: "a", old_line: 1, new_line: 1 },
      { kind: "del", content: "b", old_line: 2, new_line: null },
      { kind: "del", content: "c", old_line: 3, new_line: null },
      { kind: "add", content: "B", old_line: null, new_line: 2 },
      { kind: "add", content: "C", old_line: null, new_line: 3 },
      { kind: "context", content: "d", old_line: 4, new_line: 4 },
    ]);
  });
});
