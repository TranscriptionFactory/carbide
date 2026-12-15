import { describe, expect, it } from "vitest";
import { display_tool_input } from "$lib/features/assistant/domain/tool_input_display";

const VAULT_ID =
  "23ad22bb0fb59116df0006dd7c554a1350690898d8ff5663ce2f293e712a37b8";

describe("display_tool_input", () => {
  it("hides the vault id and leads with the path", () => {
    const summary = JSON.stringify({
      vault_id: VAULT_ID,
      path: "Projects/Study.md",
      operation: { kind: "insert_at_heading", heading: "Results", text: "x" },
    });
    expect(display_tool_input(summary)).toEqual({
      headline: "Projects/Study.md",
      fields: [
        { key: "path", value: "Projects/Study.md" },
        { key: "operation.kind", value: "insert_at_heading" },
        { key: "operation.heading", value: "Results" },
        { key: "operation.text", value: "x" },
      ],
    });
  });

  it.each([
    [{ query: "probe", limit: 5 }, "probe"],
    [{ limit: 5, tag: "x" }, "5"],
    [{ vault_id: VAULT_ID }, ""],
  ])("picks the headline for %j", (args, headline) => {
    expect(display_tool_input(JSON.stringify(args)).headline).toBe(headline);
  });

  it("keeps arrays as compact JSON values", () => {
    expect(display_tool_input('{"paths":["a.md","b.md"]}').fields).toEqual([
      { key: "paths", value: '["a.md","b.md"]' },
    ]);
  });

  it("salvages complete string pairs from a truncated summary", () => {
    const truncated = `{"vault_id":"${VAULT_ID}","path":"Projects/Study.md","operation":{"kind":"insert_at_heading","heading":"Res \\"q\\"","text":"Held…`;
    expect(display_tool_input(truncated)).toEqual({
      headline: "Projects/Study.md",
      fields: [
        { key: "path", value: "Projects/Study.md" },
        { key: "kind", value: "insert_at_heading" },
        { key: "heading", value: 'Res "q"' },
      ],
    });
  });

  it.each([
    ["", ""],
    ["not json", "not json"],
    ["[1,2]", "[1,2]"],
    [`{"vault_id":"${VAULT_ID}","limit":3`, '{"limit":3'],
  ])("shows %j raw when it has no fields", (summary, headline) => {
    expect(display_tool_input(summary)).toEqual({ headline, fields: [] });
  });
});
