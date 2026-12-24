import { describe, expect, it, vi } from "vitest";
import { create_chat_seam } from "../helpers/assistant_chat_seam";
import { create_test_run_starter } from "../../adapters/test_run_starter";
import {
  to_retrieval_scope,
  type AssistantScope,
  type RunEvent,
} from "$lib/features/assistant";
import type { BaseQuery } from "$lib/features/bases";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type {
  DateRange,
  HybridSearchHit,
  KeywordOnlyReason,
} from "$lib/shared/types/search";

const NO_TOPIC = "What did I write last week?";
const WITH_TOPIC = "What did I write about zebras last week?";

const provider: AiProviderConfig = {
  id: "ollama",
  name: "Ollama",
  transport: { kind: "cli", command: "ollama", args: ["run", "{model}"] },
  model: "qwen3:8b",
};

type NoteSearch = { hits: string[]; keyword_only: KeywordOnlyReason | null };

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
  };
}

function setup(input: {
  in_window: NoteSearch[];
  all_dates?: NoteSearch;
  window_notes?: string[];
  include_linked?: boolean;
  mention?: string;
}) {
  const in_window = [...input.in_window];
  const respond = ({ hits, keyword_only }: NoteSearch) => ({
    hits: hits.map(
      (path): HybridSearchHit => ({
        note: note_meta(path) as never,
        score: 0.5,
        source: "fts",
      }),
    ),
    keyword_only,
  });
  const search = {
    search_blocks: vi.fn().mockResolvedValue([]),
    hybrid_search: vi.fn((...args: unknown[]) => {
      if (args[3] === null) {
        return Promise.resolve(
          respond(input.all_dates ?? { hits: [], keyword_only: null }),
        );
      }
      const next = in_window.length > 1 ? in_window.shift() : in_window[0];
      if (!next) throw new Error("no search result for the window");
      return Promise.resolve(respond(next));
    }),
    suggest_wiki_links: vi.fn(() =>
      Promise.resolve(
        input.mention
          ? [{ kind: "existing", note: note_meta(input.mention), score: 1 }]
          : [],
      ),
    ),
    get_indexed_body: vi.fn().mockResolvedValue("Linked text."),
  };
  const bases = {
    load_view: vi.fn(),
    query: vi.fn((_vault: unknown, query: BaseQuery) =>
      Promise.resolve({
        rows: (input.window_notes ?? [])
          .filter((path) =>
            query.filters.every(
              (filter) =>
                filter.operator !== "not_contains" ||
                !path.includes(filter.value),
            ),
          )
          .slice(0, query.limit)
          .map((path) => ({ note: note_meta(path) })),
        total: input.window_notes?.length ?? 0,
      }),
    ),
  };
  const run_starter = create_test_run_starter(() => [
    { type: "text", text: "answer [1]." } as RunEvent,
    { type: "done" } as RunEvent,
  ]);
  const seam = create_chat_seam({
    search,
    notes: {
      read_note: vi.fn((_vault: unknown, id: string) =>
        Promise.resolve({ markdown: `Text of ${id}.` }),
      ),
    },
    run_starter: run_starter as never,
    bases,
    include_linked_sources: () => input.include_linked ?? true,
  });

  async function retrieve(
    query: string,
    options: { scope?: AssistantScope; limit?: number } = {},
  ) {
    const outcome = await seam.retrieval.retrieve({
      query,
      pinned_titles: [],
      boost_paths: [],
      ...(options.scope ? { scope: to_retrieval_scope(options.scope) } : {}),
      ...(options.limit === undefined ? {} : { limit: options.limit }),
    });
    if (outcome.status !== "hits") {
      throw new Error(`expected hits: ${outcome.status}`);
    }
    return {
      ...outcome,
      paths: outcome.retrieved.map((note) => note.note_path),
    };
  }

  async function system_prompt_for(question: string): Promise<string> {
    for await (const event of seam.chat.query({
      question,
      provider_config: provider,
    })) {
      if (event.type === "error") throw new Error(event.error);
    }
    const run = run_starter.specs[0]?.request;
    if (run?.mode !== "text") throw new Error("expected text run");
    return run.system_prompt;
  }

  return { search, bases, retrieve, system_prompt_for };
}

const loading: NoteSearch = { hits: [], keyword_only: "model_loading" };

describe("date window while the search model loads", () => {
  it("searches the window again once the model is ready", async () => {
    const { retrieve } = setup({
      in_window: [loading, { hits: ["new.md"], keyword_only: null }],
      all_dates: { hits: ["old.md"], keyword_only: null },
    });

    const outcome = await retrieve(WITH_TOPIC);

    expect(outcome.paths).toEqual(["new.md"]);
    expect(outcome.date_window?.applied).toBe(true);
    expect(outcome.keyword_only).toBeUndefined();
  });

  it("searches the window again when a new load follows a failed one", async () => {
    const { retrieve } = setup({
      in_window: [
        { hits: [], keyword_only: "model_failed" },
        { hits: ["new.md"], keyword_only: null },
      ],
      all_dates: { hits: ["old.md"], keyword_only: null },
    });

    const outcome = await retrieve(WITH_TOPIC);

    expect(outcome.paths).toEqual(["new.md"]);
    expect(outcome.date_window?.applied).toBe(true);
    expect(outcome.keyword_only).toBeUndefined();
  });

  it("searches the window one time when embeddings are off", async () => {
    const off = { hits: [], keyword_only: "embeddings_disabled" as const };
    const { retrieve, search } = setup({
      in_window: [off],
      all_dates: { ...off, hits: ["old.md"] },
    });

    await retrieve(WITH_TOPIC);

    const ranges = search.hybrid_search.mock.calls.map((call) => call[3]);
    expect(ranges.filter((range) => range !== null)).toHaveLength(1);
  });

  it("does not say that nothing matched when only keywords were searched", async () => {
    const { system_prompt_for } = setup({
      in_window: [loading],
      all_dates: { hits: ["old.md"], keyword_only: null },
    });

    const prompt = await system_prompt_for(WITH_TOPIC);

    expect(prompt).not.toContain("found no matching note");
    expect(prompt).toContain("Only a keyword search");
    expect(prompt).toContain("can be from any date");
  });

  it("says that nothing matched when the model searched the window", async () => {
    const { system_prompt_for, search } = setup({
      in_window: [{ hits: [], keyword_only: null }],
      all_dates: { hits: ["old.md"], keyword_only: null },
    });

    expect(await system_prompt_for(WITH_TOPIC)).toContain(
      "found no matching note",
    );
    expect(search.hybrid_search).toHaveBeenCalledTimes(2);
  });
});

describe("date question with no topic", () => {
  it.each<KeywordOnlyReason>([
    "embeddings_disabled",
    "model_failed",
    "model_loading",
  ])("lists the newest notes of the window (%s)", async (keyword_only) => {
    const { retrieve, bases, search } = setup({
      in_window: [{ hits: [], keyword_only }],
      all_dates: { hits: ["old.md"], keyword_only },
      window_notes: ["newest.md", "newer.md", "new.md"],
    });

    const outcome = await retrieve(NO_TOPIC, { limit: 2 });

    expect(outcome.paths).toEqual(["newest.md", "newer.md"]);
    expect(outcome.date_window?.applied).toBe(true);
    expect(outcome.keyword_only).toBeUndefined();
    const range = search.hybrid_search.mock.calls[0]?.[3] as DateRange;
    const listing = bases.query.mock.calls[0]?.[1];
    expect(listing?.filters.slice(0, 2)).toEqual([
      { property: "modified", operator: "gte", value: String(range.start_ms) },
      { property: "modified", operator: "lt", value: String(range.end_ms) },
    ]);
    expect(listing?.sort).toEqual([{ property: "modified", descending: true }]);
  });

  it("lists the window and not one note that repeats the words of the question", async () => {
    const { retrieve } = setup({
      in_window: [{ hits: ["quote.md"], keyword_only: "embeddings_disabled" }],
      window_notes: ["new.md", "quote.md"],
    });

    expect((await retrieve(NO_TOPIC)).paths).toEqual(["new.md", "quote.md"]);
  });

  it("lists notes that have no vector yet when the model finds none", async () => {
    const { retrieve } = setup({
      in_window: [{ hits: [], keyword_only: null }],
      all_dates: { hits: ["old.md"], keyword_only: null },
      window_notes: ["new.md"],
    });

    const outcome = await retrieve(NO_TOPIC);

    expect(outcome.paths).toEqual(["new.md"]);
    expect(outcome.date_window?.applied).toBe(true);
  });

  it("keeps the ranking of the model when it found notes", async () => {
    const { retrieve, bases } = setup({
      in_window: [{ hits: ["best.md"], keyword_only: null }],
      window_notes: ["new.md"],
    });

    expect((await retrieve(NO_TOPIC)).paths).toEqual(["best.md"]);
    expect(bases.query).not.toHaveBeenCalled();
  });

  it("lists only notes in the scope, past the first page of the window", async () => {
    const { retrieve } = setup({
      in_window: [{ hits: [], keyword_only: "embeddings_disabled" }],
      window_notes: ["a.md", "b.md", "work/c.md"],
    });

    const outcome = await retrieve(NO_TOPIC, {
      scope: { folders: ["work"] },
      limit: 1,
    });

    expect(outcome.paths).toEqual(["work/c.md"]);
  });

  it("leaves out linked sources when the setting excludes them", async () => {
    const { retrieve } = setup({
      in_window: [{ hits: [], keyword_only: "embeddings_disabled" }],
      window_notes: ["@linked/papers/p.pdf", "new.md"],
      include_linked: false,
    });

    expect((await retrieve(NO_TOPIC, { limit: 1 })).paths).toEqual(["new.md"]);
  });

  it("asks for files with text only, so images take no place", async () => {
    const { retrieve, bases } = setup({
      in_window: [{ hits: [], keyword_only: "embeddings_disabled" }],
      window_notes: ["new.md"],
    });

    await retrieve(NO_TOPIC);

    expect(bases.query.mock.calls[0]?.[1].filters).toContainEqual({
      property: "word_count",
      operator: "gt",
      value: "0",
    });
  });

  it("says that nothing matched when the window holds no note", async () => {
    const { system_prompt_for } = setup({
      in_window: [{ hits: [], keyword_only: "embeddings_disabled" }],
      all_dates: { hits: ["old.md"], keyword_only: "embeddings_disabled" },
    });

    expect(await system_prompt_for(NO_TOPIC)).toContain(
      "found no matching note",
    );
  });
});

describe("date window with only mentioned notes in the prompt", () => {
  it("does not speak of notes from other dates", async () => {
    const { system_prompt_for } = setup({
      in_window: [{ hits: [], keyword_only: null }],
      mention: "plan.md",
    });

    const prompt = await system_prompt_for(
      "@plan what did I write yesterday about zebras?",
    );

    expect(prompt).not.toContain("are from other dates");
    expect(prompt).toContain("added no note to the context");
  });
});
