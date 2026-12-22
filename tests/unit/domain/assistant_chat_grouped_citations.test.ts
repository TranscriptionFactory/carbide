/**
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import {
  build_citation_map,
  match_citation_markers,
  resolve_citations,
  type AssistantCitation,
} from "$lib/features/assistant";
import { render_rag_markdown } from "$lib/features/assistant/domain/chat_markdown";
import { ChatStreamParser } from "$lib/features/assistant/domain/chat_stream_parser";

const citations: AssistantCitation[] = ["a", "b", "c"].map((name, i) => ({
  index: i + 1,
  note_path: `${name}.md`,
  title: name,
}));
const map = build_citation_map(citations);

function render(content: string): HTMLElement {
  const root = document.createElement("div");
  root.innerHTML = render_rag_markdown(content, map);
  return root;
}

function displayed(content: string): number[] {
  return [...render(content).querySelectorAll("button")].map((chip) =>
    Number(chip.textContent.replace(/\D/g, "")),
  );
}

function stored(content: string): number[] {
  return resolve_citations(content, map).map((citation) => citation.index);
}

describe("grouped citation markers", () => {
  it.each([
    ["[1, 2]", [1, 2]],
    ["[1,2]", [1, 2]],
    ["[3, 1]", [3, 1]],
    ["[1-3]", [1, 2, 3]],
    ["[1\u20133]", [1, 2, 3]],
    ["[1 - 2]", [1, 2]],
    ["[1, 2-3]", [1, 2, 3]],
  ])("displays and stores each source of %s", (marker, expected) => {
    const answer = `Fact ${marker}.`;

    expect(displayed(answer)).toEqual(expected);
    expect(stored(answer)).toEqual(expected);
    expect(match_citation_markers(answer)).toEqual(expected);
  });

  it.each([
    "[0, 1]",
    "[1, 9]",
    "[2-9]",
    "[3-1]",
    "[1-2-3]",
    "[1,]",
    "[1-999999999999]",
    "[2019-2024]",
  ])("keeps %s as text", (marker) => {
    const answer = `Range ${marker}.`;

    expect(render(answer).textContent).toBe(`Range ${marker}.\n`);
    expect(displayed(answer)).toEqual([]);
    expect(stored(answer)).toEqual([]);
  });

  it("keeps a group in code as text", () => {
    expect(displayed("`x[1, 2]`")).toEqual([]);
    expect(stored("`x[1, 2]`")).toEqual([]);
  });

  it("keeps a source list line that starts with a group visible", () => {
    const root = render("Fact [1, 2].\n\n[1, 2]: notes/a.md");

    expect(root.textContent).toContain(": notes/a.md");
    expect(root.querySelector("a")).toBeNull();
  });

  it("stores a group for a chunk border at each position", () => {
    const answer = "The migration finished in March 2024 [1, 3] on time.";
    for (let cut = 0; cut <= answer.length; cut += 1) {
      const parser = new ChatStreamParser(map);
      const events = [
        ...parser.push(answer.slice(0, cut)),
        ...parser.push(answer.slice(cut)),
        ...parser.flush(),
      ];
      expect(
        events.flatMap((event) =>
          event.type === "citation" ? [event.citation.index] : [],
        ),
      ).toEqual([1, 3]);
    }
  });
});
