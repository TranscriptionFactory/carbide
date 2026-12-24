import { describe, expect, it } from "vitest";
import { rewrite_query } from "$lib/features/assistant/domain/query_rewriter";
import type { AssistantMessage } from "$lib/features/assistant";

function user(content: string): AssistantMessage {
  return { id: content, role: "user", content, citations: [] };
}

function assistant(content: string, paths: string[] = []): AssistantMessage {
  return {
    id: content,
    role: "assistant",
    content,
    citations: paths.map((note_path, i) => ({
      index: i + 1,
      note_path,
      title: note_path,
    })),
  };
}

describe("rewrite_query", () => {
  it("resolves a bare follow-up against the prior question", () => {
    const history = [
      user("Does the project use Postgres?"),
      assistant("Yes, via SQLx.", ["db/postgres.md"]),
    ];

    const result = rewrite_query({ question: "why?", history });

    expect(result.rewritten).toBe(true);
    expect(result.query).toContain("Postgres");
    expect(result.query).not.toBe("why?");
  });

  it("resolves a pronoun-laden ellipsis against the prior question", () => {
    const history = [
      user("What databases does the project support?"),
      assistant("Postgres and SQLite.", ["db/index.md"]),
    ];

    const result = rewrite_query({
      question: "what about the second one?",
      history,
    });

    expect(result.rewritten).toBe(true);
    expect(result.query).toContain("databases");
  });

  it("leaves a self-contained question untouched", () => {
    const history = [
      user("Earlier topic"),
      assistant("Earlier answer", ["misc.md"]),
    ];

    const question = "How do I configure the embedding model in settings?";
    const result = rewrite_query({ question, history });

    expect(result.rewritten).toBe(false);
    expect(result.query).toBe(question);
    expect(result.boost_paths).toEqual([]);
  });

  it("does not merge a standalone wh-question with an unrelated prior turn", () => {
    const history = [
      user("Does the project use Postgres?"),
      assistant("Yes, via SQLx.", ["db/postgres.md"]),
    ];

    const question = "What time is the standup?";
    const result = rewrite_query({ question, history });

    expect(result.rewritten).toBe(false);
    expect(result.query).toBe(question);
  });

  it("does not rewrite a follow-up when there is no prior question", () => {
    const result = rewrite_query({ question: "why?", history: [] });

    expect(result.rewritten).toBe(false);
    expect(result.query).toBe("why?");
  });

  it("collects cited paths from recent assistant turns for a boost", () => {
    const history = [
      user("Tell me about auth"),
      assistant("...", ["auth/login.md", "auth/tokens.md"]),
    ];

    const result = rewrite_query({ question: "how does it work?", history });

    expect(result.boost_paths).toEqual(["auth/login.md", "auth/tokens.md"]);
  });

  const budget = [user("What is the Q3 budget?"), assistant("40k.")];
  const boiler = user("How is the boiler serviced?");

  it.each([
    "Tell me more",
    "tell me more about it",
    "Continue",
    "Go on, please",
    "Any examples?",
    "Can you give me some more details?",
    "Explain",
  ])("searches the subject again for a request for more: %s", (question) => {
    const result = rewrite_query({ question, history: budget });

    expect(result.rewritten).toBe(true);
    expect(result.query).toContain("What is the Q3 budget?");
  });

  it("does not search for the words of a request for more", () => {
    expect(
      rewrite_query({ question: "Tell me more", history: budget }).query,
    ).toBe("What is the Q3 budget?");
  });

  it.each([
    "Can you explain in more detail how it handles the retries?",
    "How does it behave when the connection drops during a sync?",
    "And what about the second half of the year for sales?",
  ])("recognizes a long follow-up: %s", (question) => {
    expect(rewrite_query({ question, history: budget }).query).toBe(
      `What is the Q3 budget? ${question}`,
    );
  });

  it.each([
    "warum?",
    "Und warum?",
    "¿y por qué?",
    "pourquoi ?",
    "почему?",
    "为什么？",
    "那第二个呢？",
    "它多久保养一次？",
    "なぜですか？",
    "もっと詳しく",
    "왜?",
    "那Postgres呢？",
  ])("recognizes a follow-up in another language: %s", (question) => {
    expect(rewrite_query({ question, history: budget }).query).toBe(
      `What is the Q3 budget? ${question}`,
    );
  });

  it.each([
    "How does one bake bread?",
    "What do I need to do this week?",
    "What is due this month?",
    "Which embedding model did the team choose, and when does it load?",
    "Is it possible to export notes?",
    "Postgres indexing",
    "Résumé de réunion",
    "Höhe der Kosten",
    "锅炉的保养计划是什么？",
    "这周要做什么？",
  ])("leaves a question with its own subject alone: %s", (question) => {
    expect(rewrite_query({ question, history: budget })).toEqual({
      query: question,
      rewritten: false,
      boost_paths: [],
    });
  });

  it.each([
    [["and why?"], "how often?", "How is the boiler serviced? how often?"],
    [
      ["and why?", "Tell me more", "what does it cost?"],
      "how often?",
      "How is the boiler serviced? what does it cost? how often?",
    ],
    [
      ["and the heat pump?"],
      "how often?",
      "How is the boiler serviced? and the heat pump? how often?",
    ],
  ])("keeps the subject through %j", (between, question, query) => {
    const history = [
      user("What is for dinner?"),
      assistant("Soup."),
      boiler,
      ...between.flatMap((text) => [assistant("..."), user(text)]),
      assistant("..."),
    ];

    expect(rewrite_query({ question, history }).query).toBe(query);
  });

  it("uses the first question when each question before is a follow-up", () => {
    const history = [user("What is it?"), user("why?")];

    expect(rewrite_query({ question: "how often?", history }).query).toBe(
      "What is it? how often?",
    );
  });

  it("keeps a chain of follow-ups short", () => {
    const steps = Array.from(
      { length: 10 },
      (_, n) => `and part ${String(n)}?`,
    );

    const { query } = rewrite_query({
      question: "how often?",
      history: [boiler, ...steps.map(user)],
    });

    expect(query).toBe(
      "How is the boiler serviced? and part 7? and part 8? and part 9? how often?",
    );
  });
});
