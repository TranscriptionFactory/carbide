import { describe, expect, it } from "vitest";
import { analyze_query } from "$lib/features/rag/domain/rag_query_analysis";
import type { DateRange } from "$lib/shared/types/search";

const DAY_MS = 86_400_000;
const NOW = new Date(2026, 5, 15, 12, 0, 0).getTime();

function range_of(question: string): DateRange {
  const { date_range } = analyze_query(question, NOW);
  if (date_range === null)
    throw new Error(`expected a date range: ${question}`);
  return date_range;
}

describe("analyze_query topic extraction", () => {
  it("reduces a meta-query to its bare topic", () => {
    const { topic } = analyze_query(
      "tell me about the notes I wrote about metaboloformer last week",
      NOW,
    );
    expect(topic).toBe("metaboloformer");
  });

  it("strips leading filler phrases", () => {
    expect(
      analyze_query("summarize my notes on transformer attention", NOW).topic,
    ).toBe("transformer attention");
    expect(
      analyze_query("what did I write about batch normalization", NOW).topic,
    ).toBe("batch normalization");
    expect(
      analyze_query("show me notes about gradient clipping", NOW).topic,
    ).toBe("gradient clipping");
  });

  it("leaves a self-contained question untouched", () => {
    const question = "how does the embedding model handle batching";
    const { topic, date_range } = analyze_query(question, NOW);
    expect(topic).toBe(question);
    expect(date_range).toBeNull();
  });

  it("preserves content-bearing words at the topic edges", () => {
    expect(
      analyze_query("summarize my notes on release notes", NOW).topic,
    ).toBe("release notes");
    expect(
      analyze_query("what did I write about the model I created", NOW).topic,
    ).toBe("model I created");
  });

  it("yields an empty topic when only filler and a date remain", () => {
    const { topic, date_range } = analyze_query(
      "what did I write last week",
      NOW,
    );
    expect(topic).toBe("");
    expect(date_range).not.toBeNull();
  });
});

describe("analyze_query date ranges", () => {
  it("returns no range when no date phrase is present", () => {
    expect(
      analyze_query("metaboloformer architecture", NOW).date_range,
    ).toBeNull();
  });

  it("resolves 'last week' to the previous calendar week", () => {
    const range = range_of("notes from last week");
    expect(range.end_ms - range.start_ms).toBe(7 * DAY_MS);
    expect(range.end_ms).toBeLessThanOrEqual(NOW);
  });

  it("resolves an explicit 'last N days' window", () => {
    const range = range_of("anything I wrote about rag in the last 3 days");
    expect(range).toEqual({ start_ms: NOW - 3 * DAY_MS, end_ms: NOW });
  });

  it("resolves 'yesterday' to a one-day window ending today", () => {
    const range = range_of("what did I note yesterday");
    expect(range.end_ms - range.start_ms).toBe(DAY_MS);
    expect(range.end_ms).toBeLessThanOrEqual(NOW);
  });

  it("resolves 'today' to a window ending at now", () => {
    const range = range_of("today's notes on clustering");
    expect(range.end_ms).toBe(NOW);
    expect(range.start_ms).toBeLessThan(NOW);
  });

  it("prefers the numeric window over the bare 'last week' rule", () => {
    const { date_range } = analyze_query("notes from the last 2 weeks", NOW);
    expect(date_range).toEqual({ start_ms: NOW - 14 * DAY_MS, end_ms: NOW });
  });

  it("removes the date phrase from the extracted topic", () => {
    const { topic } = analyze_query(
      "what did I write about metaboloformer training this week",
      NOW,
    );
    expect(topic).toBe("metaboloformer training");
  });
});

describe("analyze_query date words that are not a time of writing", () => {
  it.each([
    "What is the state of the art today?",
    "What are my goals for this year?",
    "How does last month's budget compare to the plan?",
    "Which books did I finish recently?",
    "What did I change in my diet last month?",
    "What should I write this week?",
    "What did I write about last month's budget?",
    "What do my notes say about sleep in the last 3 days?",
    "Who wrote the report we got yesterday?",
  ])("does not filter and keeps the words of: %s", (question) => {
    const { topic, date_range } = analyze_query(question, NOW);
    const date_words =
      question.match(
        /today|this year|last month|recently|this week|last 3 days|yesterday/,
      )?.[0] ?? "";

    expect(date_range).toBeNull();
    expect(date_words).not.toBe("");
    expect(topic).toContain(date_words);
  });
});

describe("analyze_query date words that are a time of writing", () => {
  it.each([
    "What did I write last week?",
    "what have I written about rag this month",
    "What I’ve edited today",
    "which notes did I update yesterday",
    "notes edited in the last 2 weeks",
    "show me my notes about rag from last month",
    "last week's notes on rag",
    "what have I noted recently",
  ])("filters: %s", (question) => {
    expect(analyze_query(question, NOW).date_range).not.toBeNull();
  });

  it("yields an empty topic when only punctuation remains", () => {
    expect(analyze_query("What did I write last week?", NOW).topic).toBe("");
  });

  it("keeps a topic that is not in the Latin script", () => {
    expect(
      analyze_query("what did I write about 睡眠 last week?", NOW).topic,
    ).toContain("睡眠");
  });

  it("removes a possessive date from the topic", () => {
    expect(analyze_query("last week's notes on rag", NOW).topic).toBe("rag");
  });
});

describe("analyze_query write verbs outside the clause of the date", () => {
  it.each([
    "What did I write about the budget? And what is due this week?",
    "What is due this week? And what did I write about the budget?",
    "what did I write about the budget and what is due this week",
    "What is due this week, and what did I write about the budget?",
    "I edited the plan. Who is on call today?",
    "What do my notes say we changed last year?",
    "Do any of my notes mention what we added last month?",
    "My notes say that we changed the plan last year, why?",
  ])("does not filter: %s", (question) => {
    expect(analyze_query(question, NOW).date_range).toBeNull();
  });

  it.each([
    "What did I write about the budget? And this week?",
    "What did I write about the budget? What about last month?",
    "What is due? And what did I write this week?",
    "What did I write about Dr. Smith last week?",
    "What did I write about v2.0 last week?",
    "Which notes that mention rag did I change last week?",
    "Which notes did I update last week that say draft?",
  ])("still filters: %s", (question) => {
    expect(analyze_query(question, NOW).date_range).not.toBeNull();
  });
});

describe("analyze_query topics with a conjunction or an abbreviation", () => {
  it.each([
    [
      "What did I write about Rust and how it handles errors last week?",
      "Rust and how it handles errors",
    ],
    ["What did I write about U.S. policy last week?", "U.S. policy"],
    [
      "What did I write about Rust and why people like it last week?",
      "Rust and why people like it",
    ],
    [
      "What did I write about Rust and what the compiler does last week?",
      "Rust and what the compiler does",
    ],
    [
      "What did I write about sleep, and when I wake up this month?",
      "sleep, and when I wake up",
    ],
    ["What did I write about J. Smith last week?", "J. Smith"],
    ["What did I write about Acme Inc. policy last week?", "Acme Inc. policy"],
  ])("filters and keeps the topic of: %s", (question, topic) => {
    const analysis = analyze_query(question, NOW);

    expect(analysis.date_range).not.toBeNull();
    expect(analysis.topic).toContain(topic);
  });

  it.each([
    "What did I write about the budget and how do we pay for it this week?",
    "What did I write about the budget and what's due this week?",
    "What did I write about the budget and why isn't it done this week?",
    "What did I write about the budget and what happened this week?",
    "What did I write about the budget and which tasks are due this week?",
    "What did I write about the budget and how many tasks are due this week?",
    "I wrote about the U.S. What is due this week?",
    "I edited plan B. Who is on call today?",
  ])("does not filter by the date of a second question: %s", (question) => {
    expect(analyze_query(question, NOW).date_range).toBeNull();
  });
});

describe("analyze_query topics that ask about the present", () => {
  it.each([
    ["Rust and who uses it", "last week"],
    ["Rust and what makes it fast", "last week"],
    ["Rust and what makes it fast", "yesterday"],
    ["parsers and who maintains them", "in the last 3 days"],
    ["Rust and who uses the parser", "last month"],
  ])(
    "filters, because a present verb has no past date: %s %s",
    (topic, date) => {
      const analysis = analyze_query(
        `What did I write about ${topic} ${date}?`,
        NOW,
      );

      expect(analysis.date_range).not.toBeNull();
      expect(analysis.topic).toContain(topic);
    },
  );

  it.each([
    "What did I write about Rust and who uses it this week?",
    "What did I write about Rust and what makes it slow today?",
    "What did I write about Rust and who used it last week?",
    "What did I write about Rust and who was on call last week?",
    "What did I write about Rust and who has left last week?",
    "What did I write about Rust and what features shipped last week?",
    "What did I write about Rust and who uses it and what happened last week?",
    "Rust is popular, and who uses it last week?",
  ])("does not filter: %s", (question) => {
    expect(analyze_query(question, NOW).date_range).toBeNull();
  });

  it("reads a question about notes on today as notes written today", () => {
    const { topic, date_range } = analyze_query(
      "What did I write about today?",
      NOW,
    );

    expect(topic).toBe("");
    expect(date_range).toEqual({
      start_ms: new Date(2026, 5, 15).getTime(),
      end_ms: NOW,
    });
  });
});
