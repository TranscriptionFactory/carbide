import { describe, expect, it, vi } from "vitest";
import type {
  AssistantChatQueryInput,
  AssistantChatStreamEvent,
  AssistantContextStats,
} from "$lib/features/assistant";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type { KeywordOnlyReason } from "$lib/shared/types/search";
import { create_test_run_starter } from "../../adapters/test_run_starter";
import { create_chat_seam } from "../helpers/assistant_chat_seam";

const provider: AiProviderConfig = {
  id: "ollama",
  name: "Ollama",
  transport: { kind: "cli", command: "ollama", args: ["run", "{model}"] },
  model: "qwen3:8b",
};

const attachment = {
  path: "notes/open.md",
  title: "Open",
  content: "The open document.",
};

function note_meta(path: string, title: string) {
  return {
    id: path,
    path,
    name: title,
    title,
    blurb: "",
    mtime_ms: 0,
    ctime_ms: 0,
    size_bytes: 100,
    file_type: "md",
  };
}

type Vault = {
  found?: string[];
  mentionable?: string[];
  failing_mentions?: string[];
  keyword_only?: KeywordOnlyReason | null;
  indexing?: boolean;
};

function chat_over(vault: Vault) {
  const starter = create_test_run_starter(() => [
    { type: "text", text: "Answer." },
    { type: "done" },
  ]);
  const { chat } = create_chat_seam({
    search: {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: (vault.found ?? []).map((name) => ({
          note: note_meta(`notes/${name}.md`, name),
          score: 0.9,
          source: "fts",
        })),
        keyword_only: vault.keyword_only ?? null,
      }),
      suggest_wiki_links: vi.fn((_vault: unknown, name: string) => {
        if (vault.failing_mentions?.includes(name)) {
          return Promise.reject(new Error("index is locked"));
        }
        return Promise.resolve(
          vault.mentionable?.includes(name)
            ? [
                {
                  kind: "existing",
                  note: note_meta(`notes/${name}.md`, name),
                  score: 1,
                },
              ]
            : [],
        );
      }),
      get_embedding_status: vi.fn().mockResolvedValue({
        total_notes: 10,
        embedded_notes: 4,
        eligible_notes: 10,
        embedded_eligible_notes: vault.indexing ? 4 : 10,
        skipped_notes: 0,
        embed_attempt_completed: !vault.indexing,
        embedding_enabled: true,
        model_version: "test",
        is_embedding: vault.indexing ?? false,
      }),
    },
    notes: { read_note: vi.fn().mockResolvedValue({ markdown: "Body." }) },
    run_starter: starter as never,
    tag: {
      get_notes_for_tag_prefix: vi.fn().mockResolvedValue(["notes/a.md"]),
    },
    bases: { load_view: vi.fn(), query: vi.fn() },
  });
  return chat;
}

async function ask(
  vault: Vault,
  input: Partial<AssistantChatQueryInput> = {},
): Promise<{ text: string; stats: AssistantContextStats | null }> {
  const events: AssistantChatStreamEvent[] = [];
  for await (const event of chat_over(vault).query({
    question: "What are the costs?",
    provider_config: provider,
    ...input,
  })) {
    events.push(event);
  }
  const sources = events.find((event) => event.type === "sources");
  return {
    text: events
      .map((event) => (event.type === "text" ? event.text : ""))
      .join(""),
    stats: sources?.type === "sources" ? sources.stats : null,
  };
}

describe("AssistantChatService with no result from a keyword-only search", () => {
  it.each([
    [
      "model_loading",
      "Only a keyword search ran: the search model is still loading.",
    ],
    ["embeddings_disabled", "Only a keyword search ran: embeddings are off."],
    [
      "model_failed",
      "Only a keyword search ran: the search model did not load.",
    ],
  ] as const)("adds the cause: %s", async (keyword_only, cause) => {
    const { text } = await ask({ keyword_only });

    expect(text).toBe(
      `I couldn't find anything in your vault that answers that. ${cause}`,
    );
  });

  it("adds the cause while the vault is indexed", async () => {
    const { text } = await ask({
      keyword_only: "model_loading",
      indexing: true,
    });

    expect(text).toContain("still being indexed (4 of 10 notes)");
    expect(text).toContain(
      "Only a keyword search ran: the search model is still loading.",
    );
  });

  it("adds no cause when the model took part", async () => {
    const { text } = await ask({});

    expect(text).toBe(
      "I couldn't find anything in your vault that answers that.",
    );
  });
});

describe("AssistantChatService with no result inside a scope", () => {
  it.each([
    [{ notes: ["notes/plan.md"] }, 'in the note "plan"'],
    [{ folders: ["projects/"] }, 'in the folder "projects"'],
    [{ tags: ["work"] }, "in notes tagged #work"],
    [{ notes: [], folders: [], tags: [], bases: [] }, "in your vault"],
  ])("names what was searched: %j", async (scope, place) => {
    const { text } = await ask({}, { scope });

    expect(text).toBe(`I couldn't find anything ${place} that answers that.`);
  });
});

describe("AssistantChatService with a mention that matches no note", () => {
  const question = "What does @ghost say about costs?";

  it("sends the other notes and names the mention", async () => {
    const { text, stats } = await ask({ found: ["a"] }, { question });

    expect(text).toBe("Answer.");
    expect(stats?.used).toBe(1);
    expect(stats?.dropped_mentions).toEqual(["ghost"]);
  });

  it("names only the mention that has no note", async () => {
    const { stats } = await ask(
      { mentionable: ["plan"] },
      { question: "Compare @plan and @[old ghost]" },
    );

    expect(stats?.used).toBe(1);
    expect(stats?.dropped_mentions).toEqual(["old ghost"]);
  });

  it("names a mention whose lookup failed", async () => {
    const { stats } = await ask(
      { found: ["a"], failing_mentions: ["ghost"] },
      { question },
    );

    expect(stats?.dropped_mentions).toEqual(["ghost"]);
  });

  it("names it when the search found nothing", async () => {
    const { text } = await ask({}, { question });

    expect(text).toBe(
      "I couldn't find anything in your vault that answers that.\n\nMentioned but not sent: ghost.",
    );
  });

  it("names it when the scope removed every note", async () => {
    const { text } = await ask(
      { found: ["a"] },
      { question, scope: { folders: ["elsewhere"] } },
    );

    expect(text).toContain("your active scope filtered them all out");
    expect(text).toContain("Mentioned but not sent: ghost.");
  });

  it.each([
    ["the search found nothing", {}, {}],
    [
      "the scope removed every note",
      { found: ["a"] },
      { scope: { folders: ["elsewhere"] } },
    ],
  ])(
    "names it when the answer uses only the attached document and %s",
    async (_name, vault, input) => {
      const { text, stats } = await ask(vault, {
        question,
        attachment,
        ...input,
      });

      expect(text).toBe("Answer.");
      expect(stats).toEqual({
        retrieved: 0,
        used: 0,
        truncated: 0,
        dropped_mentions: ["ghost"],
      });
    },
  );

  it("sends no source event for an attached document without a mention", async () => {
    const { stats } = await ask({}, { attachment });

    expect(stats).toBeNull();
  });
});
