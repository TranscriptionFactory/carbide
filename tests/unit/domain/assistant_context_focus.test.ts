import { describe, expect, it } from "vitest";
import {
  assemble_context,
  type ContextBlock,
  type ContextBudget,
} from "$lib/features/assistant";
import { text_cost } from "$lib/features/assistant/domain/context_assembler";

const MARK = "[text left out]";

function cut(
  text: string,
  focus: { start: number; end: number }[],
  available: number,
  overrides: Partial<ContextBlock> = {},
) {
  const budget: ContextBudget = {
    token_budget: available,
    reserve_tokens: 0,
    chars_per_token: 1,
    min_block_chars: 10,
  };
  const block: ContextBlock = {
    id: "a",
    note_path: "a.md",
    title: "A",
    text,
    score: 1,
    source_tag: "both",
    pinned: false,
    focus,
    ...overrides,
  };
  return (
    assemble_context([{ id: "s", blocks: [block] }], budget).blocks[0]?.text ??
    ""
  );
}

function range_of(text: string, part: string) {
  const start = text.indexOf(part);
  return { start, end: start + part.length };
}

describe("assemble_context with a focus", () => {
  const text = `${"a".repeat(1000)}MATCH${"b".repeat(1000)}`;

  it("shares the room that is left between the two sides", () => {
    const kept = cut(text, [range_of(text, "MATCH")], 400);

    expect(kept).toContain("MATCH");
    const before = kept.split("a").length;
    const after = kept.split("b").length;
    expect(Math.abs(before - after)).toBeLessThanOrEqual(1);
    expect(kept.length).toBeGreaterThan(390);
    expect(kept.length).toBeLessThanOrEqual(400);
  });

  it.each([
    ["start", `MATCH${"b".repeat(2000)}`],
    ["end", `${"a".repeat(2000)}MATCH`],
  ])("gives the whole room to one side at the %s", (_place, edge) => {
    const kept = cut(edge, [range_of(edge, "MATCH")], 400);

    expect(kept).toContain("MATCH");
    expect(kept.split(MARK)).toHaveLength(2);
    expect(kept.length).toBeGreaterThan(390);
  });

  it("keeps the first focus when there is no room for all", () => {
    const two = `${"a".repeat(500)}${"X".repeat(200)}${"b".repeat(500)}${"Y".repeat(200)}`;

    const kept = cut(
      two,
      [range_of(two, "Y".repeat(200)), range_of(two, "X".repeat(200))],
      300,
    );

    expect(kept).toContain("Y".repeat(200));
    expect(kept).not.toContain("X".repeat(200));
  });

  it("keeps the start of a focus that is larger than the budget", () => {
    const large = `${"a".repeat(500)}START${"c".repeat(3000)}`;

    const kept = cut(large, [{ start: 500, end: large.length }], 300);

    expect(kept).toContain("START");
    expect(kept.length).toBeLessThanOrEqual(300);
  });

  it("gives the room that is left to the start of the next focus", () => {
    const two = `${"a".repeat(500)}${"X".repeat(200)}${"b".repeat(500)}START${"Y".repeat(400)}`;

    for (let size = 300; size < 330; size += 1) {
      const kept = cut(
        two,
        [
          range_of(two, "X".repeat(200)),
          { start: two.indexOf("START"), end: two.length },
        ],
        size,
      );

      expect(kept).toContain("X".repeat(200));
      expect(kept).toContain("STARTY");
      expect(kept.length).toBeLessThanOrEqual(size);
    }
  });

  it("stays in the budget for text that costs more than its length", () => {
    const cjk = `${"漢".repeat(900)}要点${"字".repeat(900)}`;

    const kept = cut(cjk, [range_of(cjk, "要点")], 800);

    expect(kept).toContain("要点");
    expect(text_cost(kept)).toBeLessThanOrEqual(800);
    expect(text_cost(kept)).toBeGreaterThan(780);
  });

  it("never cuts an emoji in half", () => {
    const emoji = `a${"😀".repeat(300)}MATCH${"😀".repeat(300)}`;

    for (let size = 100; size < 110; size += 1) {
      const kept = cut(emoji, [range_of(emoji, "MATCH")], size);

      expect(kept).toContain("MATCH");
      expect(kept.isWellFormed()).toBe(true);
      expect(kept.length).toBeLessThanOrEqual(size);
    }
  });

  it("does not leave out a gap that is shorter than the mark", () => {
    const near = `${"a".repeat(500)}ONE-----TWO${"b".repeat(500)}`;

    const kept = cut(near, [range_of(near, "ONE"), range_of(near, "TWO")], 100);

    expect(kept).toContain("ONE-----TWO");
  });
});
