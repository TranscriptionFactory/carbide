import { describe, expect, it } from "vitest";
import {
  and_of_or,
  or_then_and,
} from "../helpers/compiled_logical_grouping.svelte";

describe("Svelte compiler output for mixed && and ||", () => {
  it("keeps a && (b || c) grouped", () => {
    expect(and_of_or(false, false, true)).toBe(false);
  });

  it("keeps (a || b) && c grouped", () => {
    expect(or_then_and(true, false, false)).toBe(false);
  });
});
