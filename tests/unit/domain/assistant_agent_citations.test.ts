import { describe, expect, it } from "vitest";
import {
  citations_from_tools,
  is_citation_source_tool,
} from "$lib/features/assistant/domain/agent_citations";

describe("is_citation_source_tool", () => {
  it("accepts path-bearing carbide read tools", () => {
    expect(is_citation_source_tool("mcp__carbide__read_note")).toBe(true);
    expect(is_citation_source_tool("mcp__carbide__get_note_metadata")).toBe(
      true,
    );
    expect(is_citation_source_tool("Read")).toBe(true);
  });

  it("rejects non-source tools", () => {
    expect(is_citation_source_tool("mcp__carbide__search_notes")).toBe(false);
    expect(is_citation_source_tool("mcp__carbide__list_notes")).toBe(false);
    expect(is_citation_source_tool("mcp__carbide__update_note")).toBe(false);
    expect(is_citation_source_tool("Write")).toBe(false);
    expect(is_citation_source_tool("mcp__other__read_note")).toBe(false);
  });
});

describe("citations_from_tools", () => {
  const vault = "/vault/root";

  it("derives a citation from a single read_note call", () => {
    const citations = citations_from_tools(
      [
        {
          name: "mcp__carbide__read_note",
          input_summary: '{"vault_id":"v1","path":"notes/a.md"}',
          ok: true,
        },
      ],
      vault,
    );
    expect(citations).toEqual([
      { index: 1, note_path: "notes/a.md", title: "a" },
    ]);
  });

  it("numbers and orders multiple distinct notes by first appearance", () => {
    const citations = citations_from_tools(
      [
        {
          name: "mcp__carbide__read_note",
          input_summary: '{"path":"b.md"}',
          ok: true,
        },
        {
          name: "Read",
          input_summary: '{"file_path":"sub/A Note.md"}',
          ok: true,
        },
      ],
      vault,
    );
    expect(citations).toEqual([
      { index: 1, note_path: "b.md", title: "b" },
      { index: 2, note_path: "sub/A Note.md", title: "A Note" },
    ]);
  });

  it("normalizes absolute harness paths to vault-relative", () => {
    const citations = citations_from_tools(
      [
        {
          name: "Read",
          input_summary: '{"file_path":"/vault/root/notes/a.md"}',
          ok: true,
        },
      ],
      vault,
    );
    expect(citations).toEqual([
      { index: 1, note_path: "notes/a.md", title: "a" },
    ]);
  });

  it("prefers structural paths over a truncated summary", () => {
    const citations = citations_from_tools(
      [
        {
          name: "Read",
          input_summary: '{"content":"…","file_path":"/vault/ro',
          ok: true,
          paths: ["/vault/root/notes/b.md"],
        },
      ],
      vault,
    );
    expect(citations).toEqual([
      { index: 1, note_path: "notes/b.md", title: "b" },
    ]);
  });

  it("deduplicates absolute and relative forms of the same note", () => {
    const citations = citations_from_tools(
      [
        {
          name: "mcp__carbide__read_note",
          input_summary: '{"path":"a.md"}',
          ok: true,
        },
        {
          name: "Read",
          input_summary: '{"file_path":"/vault/root/a.md"}',
          ok: true,
        },
      ],
      vault,
    );
    expect(citations).toEqual([{ index: 1, note_path: "a.md", title: "a" }]);
  });

  it("excludes mutating tools even when they carry a path", () => {
    const citations = citations_from_tools(
      [
        {
          name: "mcp__carbide__update_note",
          input_summary: '{"path":"a.md","content":"…"}',
          ok: true,
        },
        { name: "Write", input_summary: '{"file_path":"b.md"}', ok: true },
      ],
      vault,
    );
    expect(citations).toEqual([]);
  });

  it("ignores read tools whose input carries no path (query-only)", () => {
    const citations = citations_from_tools(
      [
        {
          name: "mcp__carbide__search_notes",
          input_summary: '{"query":"foo"}',
          ok: true,
        },
      ],
      vault,
    );
    expect(citations).toEqual([]);
  });

  it("falls back to no citation when a JSON summary is truncated and no structural paths exist", () => {
    const citations = citations_from_tools(
      [
        {
          name: "mcp__carbide__read_note",
          input_summary: '{"path":"notes/tr',
          ok: true,
        },
      ],
      vault,
    );
    expect(citations).toEqual([]);
  });

  const read = (path: string, ok?: boolean) => ({
    name: "Read",
    input_summary: "{}",
    paths: [path],
    ...(ok === undefined ? {} : { ok }),
  });

  it("leaves out a read that failed or never finished", () => {
    const citations = citations_from_tools(
      [read("failed.md", false), read("open.md"), read("good.md", true)],
      vault,
    );
    expect(citations).toEqual([
      { index: 1, note_path: "good.md", title: "good" },
    ]);
  });

  it("cites a note whose second read succeeded", () => {
    const citations = citations_from_tools(
      [read("a.md", false), read("a.md", true)],
      vault,
    );
    expect(citations.map((c) => c.note_path)).toEqual(["a.md"]);
  });

  it.each([
    "/etc/passwd",
    "/vault/root-2/a.md",
    "C:\\other\\a.md",
    "\\\\server\\share\\a.md",
    "~/a.md",
    "../other/a.md",
    "/vault/root/../other/a.md",
    "notes/../../other/a.md",
  ])("leaves out %s, which is outside the vault", (path) => {
    expect(citations_from_tools([read(path, true)], vault)).toEqual([]);
  });

  it("keeps a note whose name starts with dots", () => {
    const citations = citations_from_tools([read("..draft.md", true)], vault);
    expect(citations.map((c) => c.note_path)).toEqual(["..draft.md"]);
  });

  it("shows the folder only for titles that repeat", () => {
    const citations = citations_from_tools(
      [
        read("work/plan.md", true),
        read("home/Plan.md", true),
        read("work/notes.md", true),
      ],
      vault,
    );
    expect(citations.map((c) => c.title)).toEqual([
      "work/plan",
      "home/Plan",
      "notes",
    ]);
  });
});
