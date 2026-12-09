import { describe, it, expect } from "vitest";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";

function round_trip(markdown: string): string {
  return serialize_markdown(parse_markdown(markdown));
}

describe("ordered list start number", () => {
  it.each(["0. a\n1. b\n", "1. a\n2. b\n", "5. a\n6. b\n"])(
    "round-trips %j through three cycles",
    (markdown) => {
      const once = round_trip(markdown);
      expect(once).toBe(markdown);
      expect(round_trip(round_trip(once))).toBe(markdown);
    },
  );
});
