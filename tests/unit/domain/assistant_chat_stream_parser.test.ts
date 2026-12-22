import { describe, expect, it } from "vitest";
import { ChatStreamParser } from "$lib/features/assistant/domain/chat_stream_parser";
import { build_citation_map } from "$lib/features/assistant/domain/chat_citations";
import type {
  AssistantCitation,
  AssistantChatStreamEvent,
} from "$lib/features/assistant";

const citations: AssistantCitation[] = [
  { index: 1, note_path: "a.md", title: "A" },
  { index: 2, note_path: "b.md", title: "B" },
];

function run(...chunks: string[]): AssistantChatStreamEvent[] {
  const parser = new ChatStreamParser(build_citation_map(citations));
  const events: AssistantChatStreamEvent[] = [];
  for (const chunk of chunks) events.push(...parser.push(chunk));
  events.push(...parser.flush());
  return events;
}

function text_of(events: AssistantChatStreamEvent[]): string {
  return events
    .filter(
      (e): e is Extract<AssistantChatStreamEvent, { type: "text" }> =>
        e.type === "text",
    )
    .map((e) => e.text)
    .join("");
}

function citation_indices(events: AssistantChatStreamEvent[]): number[] {
  return events
    .filter(
      (e): e is Extract<AssistantChatStreamEvent, { type: "citation" }> =>
        e.type === "citation",
    )
    .map((e) => e.citation.index);
}

describe("ChatStreamParser", () => {
  it("emits a citation once for a marker split across chunks", () => {
    const events = run("The answer is 42 [", "1].");
    expect(text_of(events)).toBe("The answer is 42 [1].");
    expect(citation_indices(events)).toEqual([1]);
  });

  it("emits a distinct citation per mapped marker, in order", () => {
    const events = run("See [1] and ", "also [2] for details.");
    expect(text_of(events)).toBe("See [1] and also [2] for details.");
    expect(citation_indices(events)).toEqual([1, 2]);
  });

  it("does not re-emit a citation whose index repeats", () => {
    const events = run("First [1], again [1].");
    expect(citation_indices(events)).toEqual([1]);
  });

  it("ignores markers that map to no source but keeps the text", () => {
    const events = run("Real [1], phantom [9].");
    expect(text_of(events)).toBe("Real [1], phantom [9].");
    expect(citation_indices(events)).toEqual([1]);
  });

  it("preserves the full text across many small chunks", () => {
    const events = run(..."Hello [1] world".split(""));
    expect(text_of(events)).toBe("Hello [1] world");
    expect(citation_indices(events)).toEqual([1]);
  });

  it.each([
    ["a short answer", "Fact [1] end."],
    ["a long line", "The migration finished in March 2024 [1] and more [2]."],
    ["several paragraphs", "First fact is here [1].\n\nThe second one [2]."],
  ])("cites the same sources for each chunk border in %s", (_name, answer) => {
    const expected = citation_indices(run(answer));
    expect(expected[0]).toBe(1);

    for (let first = 0; first <= answer.length; first += 1) {
      for (let second = first; second <= answer.length; second += 1) {
        const events = run(
          answer.slice(0, first),
          answer.slice(first, second),
          answer.slice(second),
        );
        expect(text_of(events)).toBe(answer);
        expect(citation_indices(events)).toEqual(expected);
      }
    }
  });

  it.each([
    ["inline code", "use `args[1]` here"],
    ["a fence", "```js\nargs[1] = 0\n\nargs[2] = 0\n```\n"],
    ["a link target", "[x](https://e.com/a[1])"],
    ["a link title", '[x](https://e.com "[1]")'],
  ])("records no source for a marker in %s", (_name, answer) => {
    expect(citation_indices(run(answer))).toEqual([]);
    expect(citation_indices(run(...answer.split("")))).toEqual([]);
  });

  it("emits the citations of a complete paragraph before the answer ends", () => {
    const parser = new ChatStreamParser(build_citation_map(citations));

    const events = parser.push("First fact [1].\n\nSecond `x[2]");

    expect(citation_indices(events)).toEqual([1]);
    expect(citation_indices(parser.push("` ends."))).toEqual([]);
    expect(citation_indices(parser.flush())).toEqual([]);
  });
});
