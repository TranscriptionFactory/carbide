import { describe, expect, it, vi } from "vitest";
import type { AssistantChatQueryInput } from "$lib/features/assistant";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type {
  BlockSectionHit,
  HybridSearchHit,
} from "$lib/shared/types/search";
import { create_test_run_starter } from "../../adapters/test_run_starter";
import { create_chat_seam } from "../helpers/assistant_chat_seam";

const provider: AiProviderConfig = {
  id: "ollama",
  name: "Ollama",
  transport: { kind: "cli", command: "ollama", args: ["run", "{model}"] },
  model: "qwen3:8b",
};

const MAX_BLOCK_CHARS = 2000;
const FACT = "The boiler valve was replaced by Ines.";

function note_meta(path: string) {
  return {
    id: path,
    path,
    name: path,
    title: path,
    blurb: "",
    mtime_ms: 0,
    ctime_ms: 0,
    size_bytes: 100,
    file_type: "md",
  } as never;
}

function log_lines(count: number, facts: Record<number, string>): string[] {
  return Array.from(
    { length: count },
    (_, line) => facts[line] ?? `Entry ${String(line)}: nothing to report.`,
  );
}

function section_hit(
  start_line: number,
  end_line: number,
  matched_lines?: BlockSectionHit["matched_lines"],
  distance = 0.1,
): BlockSectionHit {
  return {
    note: note_meta("log.md"),
    heading_id: `h${String(start_line)}`,
    heading: "Log",
    start_line,
    end_line,
    matched_lines,
    distance,
  };
}

function keyword_hit(
  line: number,
  matched_section?: HybridSearchHit["matched_section"],
): HybridSearchHit {
  return {
    note: note_meta("log.md"),
    score: 0.03,
    source: "fts",
    line,
    matched_section,
  };
}

async function sent_text(input: {
  lines: string[];
  hits?: HybridSearchHit[];
  blocks?: BlockSectionHit[];
  assembler_options?: AssistantChatQueryInput["assembler_options"];
}): Promise<string> {
  const run_starter = create_test_run_starter(() => [{ type: "done" }]);
  const { chat } = create_chat_seam({
    search: {
      hybrid_search: vi
        .fn()
        .mockResolvedValue({ hits: input.hits ?? [], keyword_only: null }),
      search_blocks: vi.fn().mockResolvedValue(input.blocks ?? []),
    },
    notes: {
      read_note: vi
        .fn()
        .mockResolvedValue({ markdown: input.lines.join("\n") }),
    },
    run_starter: run_starter as never,
  });
  for await (const _event of chat.query({
    question: "Who replaced the boiler valve?",
    provider_config: provider,
    assembler_options: input.assembler_options ?? {
      max_block_chars: MAX_BLOCK_CHARS,
    },
  })) {
    void _event;
  }
  const request = run_starter.specs[0]?.request;
  if (request?.mode !== "text") throw new Error("expected a text run");
  const prompt = request.messages.at(-1)?.content;
  if (typeof prompt !== "string") throw new Error("expected a text prompt");
  const source = /<source [^>]*>\n([\s\S]*)\n<\/source>/.exec(prompt)?.[1];
  if (source === undefined) throw new Error("no source in the prompt");
  return source;
}

describe("a long section that the search matched in its middle", () => {
  const lines = log_lines(300, { 0: "## Boiler log", 150: FACT });

  it("keeps the lines that the block search matched", async () => {
    const text = await sent_text({
      lines,
      blocks: [section_hit(0, 299, { start_line: 145, end_line: 155 })],
    });

    for (const line of lines.slice(145, 156)) expect(text).toContain(line);
    expect(text.length).toBeLessThanOrEqual(MAX_BLOCK_CHARS);
  });

  it("keeps the heading and marks each place where text is left out", async () => {
    const text = await sent_text({
      lines,
      blocks: [section_hit(0, 299, { start_line: 145, end_line: 155 })],
    });

    expect(text.startsWith("## Boiler log\n…[text left out]\n")).toBe(true);
    expect(text.endsWith("\n…[text left out]\n")).toBe(true);
    expect(text.match(/\[text left out\]/g)).toHaveLength(2);
  });

  it("keeps the line that the keyword search matched in a section", async () => {
    const text = await sent_text({
      lines,
      hits: [keyword_hit(150, { start_line: 0, end_line: 299 })],
      blocks: [section_hit(0, 299)],
    });

    expect(text).toContain(FACT);
  });

  it("keeps the line that the keyword search matched when no section was found", async () => {
    const text = await sent_text({ lines, hits: [keyword_hit(150)] });

    expect(text).toContain(FACT);
    expect(text).toContain("Entry 149");
    expect(text).toContain("Entry 151");
  });

  it("keeps the match of each search", async () => {
    const both = log_lines(300, { 100: "Block match.", 220: "Word match." });

    const text = await sent_text({
      lines: both,
      hits: [keyword_hit(220, { start_line: 0, end_line: 299 })],
      blocks: [section_hit(0, 299, { start_line: 98, end_line: 102 })],
    });

    expect(text).toContain("Block match.");
    expect(text).toContain("Word match.");
  });

  it("keeps the match when the total budget cuts the block again", async () => {
    const text = await sent_text({
      lines,
      blocks: [section_hit(0, 299, { start_line: 149, end_line: 151 })],
      assembler_options: {
        token_budget: 200,
        reserve_tokens: 0,
        max_block_chars: MAX_BLOCK_CHARS,
      },
    });

    expect(text).toContain(FACT);
    expect(text.length).toBeLessThanOrEqual(800);
  });
});

describe("a match in one of several sections", () => {
  const lines = log_lines(400, {
    0: "## First",
    200: "## Second",
    300: FACT,
    390: "## Short",
    392: "The spare key is in the shed.",
  });

  it("finds the matched lines after the sections in front of them", async () => {
    const text = await sent_text({
      lines,
      blocks: [
        section_hit(390, 395, undefined, 0.1),
        section_hit(200, 389, { start_line: 299, end_line: 301 }, 0.2),
      ],
    });

    expect(text).toContain(FACT);
    expect(text).toContain("The spare key is in the shed.");
    expect(text).toContain("## Second");
  });

  it("ignores a keyword line that is in no section that was found", async () => {
    const text = await sent_text({
      lines,
      hits: [keyword_hit(10)],
      blocks: [section_hit(200, 389, { start_line: 299, end_line: 301 })],
    });

    expect(text).toContain(FACT);
    expect(text).not.toContain("Entry 10:");
  });
});

describe("the best section when a different section has matched lines", () => {
  const best = Array.from(
    { length: 15 },
    (_, line) => `Best ${String(line)}: ${"b".repeat(50)}`,
  );
  const second = Array.from(
    { length: 100 },
    (_, line) => `Second ${String(line)}: ${"s".repeat(50)}`,
  );
  const lines = [...best, ...second];

  it("keeps the best section and the start of the match that has no room", async () => {
    const text = await sent_text({
      lines,
      blocks: [
        section_hit(0, 14, undefined, 0.1),
        section_hit(15, 114, { start_line: 40, end_line: 56 }, 0.2),
      ],
      assembler_options: { max_block_chars: 1536 },
    });

    for (const line of best) expect(text).toContain(line);
    expect(text).toContain("Second 25:");
    expect(text).not.toContain("Second 41:");
    expect(text.length).toBeLessThanOrEqual(1536);
  });

  it("keeps the best section when the total budget cuts the block", async () => {
    const text = await sent_text({
      lines,
      blocks: [
        section_hit(0, 14, undefined, 0.1),
        section_hit(15, 114, { start_line: 40, end_line: 56 }, 0.2),
      ],
      assembler_options: { token_budget: 384, reserve_tokens: 0 },
    });

    for (const line of best) expect(text).toContain(line);
    expect(text.length).toBeLessThanOrEqual(1536);
  });

  it("keeps the start of a keyword section that is longer than the cap", async () => {
    const text = await sent_text({
      lines: [...second, ...best],
      hits: [keyword_hit(105, { start_line: 0, end_line: 99 })],
      blocks: [section_hit(100, 114)],
      assembler_options: { max_block_chars: 1536 },
    });

    expect(text.startsWith("Second 0:")).toBe(true);
    expect(text.length).toBeLessThanOrEqual(1536);
  });
});

describe("a section that fits", () => {
  it("is sent whole, without a mark", async () => {
    const lines = log_lines(30, { 15: FACT });

    const text = await sent_text({
      lines,
      blocks: [section_hit(0, 29, { start_line: 14, end_line: 16 })],
    });

    expect(text).toBe(lines.join("\n"));
  });
});
