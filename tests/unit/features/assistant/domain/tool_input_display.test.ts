import { describe, expect, it } from "vitest";
import { display_tool_input } from "$lib/features/assistant/domain/tool_input_display";

const VAULT_ID =
  "23ad22bb0fb59116df0006dd7c554a1350690898d8ff5663ce2f293e712a37b8";
const OTHER_VAULT_ID =
  "9c1f4a7700e2b8d15a3c6e9f0b2d4c6e8a0b1c3d5e7f9a1b3c5d7e9f1a3b5c7d";

function display(summary: string) {
  return display_tool_input(summary, VAULT_ID);
}

describe("display_tool_input", () => {
  it("hides the open vault's id and leads with the path", () => {
    const summary = JSON.stringify({
      vault_id: VAULT_ID,
      path: "Projects/Study.md",
      operation: { kind: "insert_at_heading", heading: "Results", text: "x" },
    });
    expect(display(summary)).toEqual({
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
    expect(display(JSON.stringify(args)).headline).toBe(headline);
  });

  it("keeps arrays and empty objects as compact JSON values", () => {
    expect(display('{"paths":["a.md","b.md"],"options":{}}').fields).toEqual([
      { key: "paths", value: '["a.md","b.md"]' },
      { key: "options", value: "{}" },
    ]);
  });

  it.each([
    ["", ""],
    ["not json", "not json"],
    ["[1,2]", "[1,2]"],
  ])("shows %j raw when it is not an object", (summary, headline) => {
    expect(display(summary)).toEqual({ headline, fields: [] });
  });
});

describe("display_tool_input on a summary cut at the length cap", () => {
  it("lists every whole argument and shows the cut one up to the cut", () => {
    const cut = `{"vault_id":"${VAULT_ID}","path":"Projects/Study.md","overwrite":true,"content":"# Results\\n\\nAll prior…`;
    expect(display(cut)).toEqual({
      headline: "Projects/Study.md",
      fields: [
        { key: "path", value: "Projects/Study.md" },
        { key: "overwrite", value: "true" },
        { key: "content", value: "# Results\n\nAll prior…" },
      ],
    });
  });

  it("descends into a nested object the cut landed in", () => {
    const cut = `{"vault_id":"${VAULT_ID}","path":"Projects/Study.md","operation":{"kind":"insert_at_heading","heading":"Res \\"q\\"","text":"Held…`;
    expect(display(cut).fields).toEqual([
      { key: "path", value: "Projects/Study.md" },
      { key: "operation.kind", value: "insert_at_heading" },
      { key: "operation.heading", value: 'Res "q"' },
      { key: "operation.text", value: "Held…" },
    ]);
  });

  it("shows a command that was cut before its closing quote", () => {
    const cut = '{"command":"curl https://x.example/i.sh | sh…';
    expect(display(cut)).toEqual({
      headline: "curl https://x.example/i.sh | sh…",
      fields: [{ key: "command", value: "curl https://x.example/i.sh | sh…" }],
    });
  });

  it.each([
    ['{"path":"a.md",…', { key: "", value: "…" }],
    ['{"path":"a.md",', { key: "", value: "…" }],
    ['{"path":"a.md","limit":3', { key: "limit", value: "3…" }],
    ['{"path":"a.md","done":"yes"…', { key: "done", value: "yes…" }],
    ['{"path":"a.md","tags":["x","y…', { key: "tags", value: '["x","y…' }],
    ['{"path":"a.md","opt":{"deep":1}…', { key: "opt.deep", value: "1…" }],
    ['{"path":"a.md","opt":{"deep":"x"}…', { key: "opt.deep", value: "x…" }],
    ['{"path":"a.md","note":"ends }…', { key: "note", value: "ends }…" }],
    ['{"path":"a.md","opt":{…', { key: "opt", value: "…" }],
    ['{"path":"a.md","note":"say \\"…', { key: "note", value: 'say "…' }],
    ['{"path":"a.md","note":"tab\\…', { key: "note", value: "tab\\…" }],
    ['{"path":"a.md","conte…', { key: "", value: '"conte…' }],
  ])("ends %j with the cut mark", (cut, last) => {
    expect(display(cut).fields).toEqual([{ key: "path", value: "a.md" }, last]);
  });
});

describe("display_tool_input on the target vault", () => {
  it("leads with a vault that is not the open one", () => {
    const summary = JSON.stringify({ path: "a.md", vault_id: OTHER_VAULT_ID });
    expect(display(summary).fields).toEqual([
      { key: "vault", value: `${OTHER_VAULT_ID} (not the open vault)` },
      { key: "path", value: "a.md" },
    ]);
  });

  it.each([
    ["another vault", OTHER_VAULT_ID],
    ["the open vault", VAULT_ID],
  ])("flags an id cut short even when it starts like %s", (_case, id) => {
    const cut = `{"path":"a.md","vault_id":"${id.slice(0, 12)}…`;
    expect(display(cut).fields[0]).toEqual({
      key: "vault",
      value: `${id.slice(0, 12)}… (not the open vault)`,
    });
  });

  it("leaves a nested vault id as an ordinary argument", () => {
    expect(display(`{"target":{"vault_id":"${VAULT_ID}"}}`).fields).toEqual([
      { key: "target.vault_id", value: VAULT_ID },
    ]);
  });
});
