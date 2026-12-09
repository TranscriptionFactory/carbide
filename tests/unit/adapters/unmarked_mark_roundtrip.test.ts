import { describe, it, expect } from "vitest";
import { schema } from "$lib/features/editor/adapters/schema";
import { serialize_markdown } from "$lib/features/editor/adapters/markdown_pipeline";

describe("marks with no markdown form", () => {
  it("keeps every child of the marked run", () => {
    const ai = schema.marks.ai_generated.create();
    const strong = schema.marks.strong.create();
    const paragraph = schema.nodes.paragraph.create(null, [
      schema.text("one ", [ai]),
      schema.text("two", [ai, strong]),
      schema.text(" three", [ai]),
    ]);
    const doc = schema.nodes.doc.create(null, [paragraph]);
    expect(serialize_markdown(doc).trim()).toBe("one **two** three");
  });
});
