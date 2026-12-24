import { describe, expect, it, vi } from "vitest";
import { RetrievalService } from "$lib/features/rag";
import { to_retrieval_scope } from "$lib/features/assistant";
import type { AssistantScope } from "$lib/features/assistant";
import { VaultStore } from "$lib/features/vault";
import { create_test_vault } from "../helpers/test_fixtures";
import type {
  BlockSectionHit,
  HybridSearchHit,
} from "$lib/shared/types/search";

const tag = { get_notes_for_tag_prefix: vi.fn().mockResolvedValue([]) };
const bases = {
  load_view: vi.fn(),
  query: vi.fn().mockResolvedValue({ rows: [], total: 0 }),
};

function note_meta(path: string, title: string, id: string) {
  return {
    id,
    path,
    name: title.toLowerCase(),
    title,
    blurb: "",
    mtime_ms: 0,
    ctime_ms: 0,
    size_bytes: 100,
    file_type: "md",
  };
}

function hit(
  path: string,
  title: string,
  id: string,
  score: number,
): HybridSearchHit {
  return { note: note_meta(path, title, id) as never, score, source: "both" };
}

function block_hit(
  path: string,
  title: string,
  id: string,
  start_line: number,
  end_line: number,
  distance: number,
): BlockSectionHit {
  return {
    note: note_meta(path, title, id) as never,
    heading_id: "h",
    heading: title,
    start_line,
    end_line,
    distance,
  };
}

function make_vault_store() {
  const store = new VaultStore();
  store.set_vault(create_test_vault({ path: "/vault/demo" as never }));
  return store;
}

function make_service(input: {
  search: unknown;
  notes?: unknown;
  tag?: unknown;
  bases?: unknown;
  vault_store?: VaultStore;
  include_linked_sources?: () => boolean;
}) {
  return new RetrievalService(
    input.search as never,
    (input.notes ?? { read_note: vi.fn() }) as never,
    input.vault_store ?? make_vault_store(),
    (input.tag ?? tag) as never,
    (input.bases ?? bases) as never,
    input.include_linked_sources ?? (() => true),
  );
}

function request(overrides: {
  query?: string;
  pinned_titles?: string[];
  boost_paths?: string[];
  scope?: AssistantScope;
  limit?: number;
}) {
  return {
    query: overrides.query ?? "what is it?",
    pinned_titles: overrides.pinned_titles ?? [],
    boost_paths: overrides.boost_paths ?? [],
    ...(overrides.scope ? { scope: to_retrieval_scope(overrides.scope) } : {}),
    ...(overrides.limit === undefined ? {} : { limit: overrides.limit }),
  };
}

describe("RetrievalService.retrieve", () => {
  it("retrieves the bare topic and a date window for a meta-query", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("notes/m.md", "M", "1", 0.9)],
        keyword_only: null,
      }),
    };
    const service = make_service({
      search,
      notes: {
        read_note: vi.fn().mockResolvedValue({ markdown: "Metaboloformer." }),
      },
    });

    await service.retrieve(
      request({
        query: "tell me about the notes I wrote about metaboloformer last week",
      }),
    );

    const call = search.hybrid_search.mock.calls[0];
    expect(call?.[1]).toMatchObject({ text: "metaboloformer" });
    expect(call?.[3]).toMatchObject({
      start_ms: expect.any(Number),
      end_ms: expect.any(Number),
    });
    expect(search.search_blocks.mock.calls[0]?.[1]).toBe("metaboloformer");
  });

  it.each([
    ["What are my goals for this year?", "What are my goals for this year?"],
    [
      "What is the state of the art today?",
      "What is the state of the art today?",
    ],
  ])("searches all dates for a topical date word: %s", async (query, text) => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi
        .fn()
        .mockResolvedValue({ hits: [], keyword_only: null }),
    };

    await make_service({ search }).retrieve(request({ query }));

    expect(search.hybrid_search.mock.calls[0]?.[1]).toMatchObject({ text });
    expect(search.hybrid_search.mock.calls[0]?.[3]).toBeNull();
    expect(search.search_blocks.mock.calls[0]?.[1]).toBe(text);
    expect(search.search_blocks.mock.calls[0]?.[3]).toBeNull();
  });

  it("searches with the full question when only punctuation is left of the topic", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi
        .fn()
        .mockResolvedValue({ hits: [], keyword_only: null }),
    };
    const query = "What did I write last week?";

    await make_service({ search }).retrieve(request({ query }));

    expect(search.hybrid_search.mock.calls[0]?.[1]).toMatchObject({
      text: query,
    });
    expect(search.hybrid_search.mock.calls[0]?.[3]).not.toBeNull();
  });

  describe("date window", () => {
    const query = "What did I write last week?";
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };

    function search_with(
      in_window: HybridSearchHit[],
      all_dates: HybridSearchHit[],
    ) {
      return {
        search_blocks: vi.fn().mockResolvedValue([]),
        hybrid_search: vi.fn((...args: unknown[]) =>
          Promise.resolve({
            hits: args[3] === null ? all_dates : in_window,
            keyword_only: null,
          }),
        ),
        suggest_wiki_links: vi.fn().mockResolvedValue([
          {
            kind: "existing",
            note: note_meta("notes/new.md", "New", "1"),
            score: 1,
          },
        ]),
      };
    }

    const recent = hit("notes/new.md", "New", "1", 0.9);
    const older = hit("notes/old.md", "Old", "2", 0.9);

    it("reports a window that it applied", async () => {
      const search = search_with([recent], [recent, older]);

      const outcome = await make_service({ search, notes }).retrieve(
        request({ query }),
      );

      expect(outcome).toMatchObject({
        status: "hits",
        retrieved: [{ note_path: "notes/new.md" }],
        date_window: { applied: true },
      });
      expect(search.hybrid_search).toHaveBeenCalledTimes(1);
    });

    it("searches all dates when the window has no note, and reports it", async () => {
      const search = search_with([], [older]);

      const outcome = await make_service({ search, notes }).retrieve(
        request({ query }),
      );

      expect(outcome).toMatchObject({
        status: "hits",
        retrieved: [{ note_path: "notes/old.md" }],
        date_window: { applied: false },
      });
    });

    it("keeps the scope when it searches all dates", async () => {
      const search = search_with([], [older]);

      const outcome = await make_service({ search, notes }).retrieve(
        request({ query, scope: { folders: ["notes"] } }),
      );

      expect(outcome.status).toBe("hits");
      expect(search.hybrid_search.mock.calls[1]?.[5]).toEqual({
        paths: [],
        prefixes: ["notes/"],
      });
    });

    it("keeps the window when its only note is a mentioned one", async () => {
      const search = search_with([recent], [recent, older]);

      const outcome = await make_service({ search, notes }).retrieve(
        request({ query, pinned_titles: ["New"] }),
      );

      expect(outcome).toMatchObject({
        status: "hits",
        retrieved: [],
        date_window: { applied: true },
      });
    });

    it("reports empty when no date has a match", async () => {
      const search = search_with([], []);

      expect(
        await make_service({ search, notes }).retrieve(request({ query })),
      ).toEqual({ status: "empty" });
    });

    it("reports no window for a question without one", async () => {
      const search = search_with([], [older]);

      const outcome = await make_service({ search, notes }).retrieve(
        request({ query: "what is old?" }),
      );

      expect(outcome).not.toHaveProperty("date_window");
      expect(search.hybrid_search).toHaveBeenCalledTimes(1);
    });
  });

  it("asks the backend to rerank context retrieval", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("notes/m.md", "M", "1", 0.9)],
        keyword_only: null,
      }),
    };
    const service = make_service({
      search,
      notes: { read_note: vi.fn().mockResolvedValue({ markdown: "M." }) },
    });

    await service.retrieve(request({ query: "metaboloformer" }));

    expect(search.hybrid_search.mock.calls[0]?.[6]).toBe(true);
  });

  // Scoping is now server-side (a resolved path/prefix filter), so a scoped
  // search no longer needs to over-fetch to survive a client-side narrowing.
  it("resolves a folder scope to a prefix filter without over-fetching", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("journal/a.md", "A", "1", 0.9)],
        keyword_only: null,
      }),
    };
    const service = make_service({
      search,
      notes: { read_note: vi.fn().mockResolvedValue({ markdown: "Entry." }) },
    });

    await service.retrieve(
      request({ query: "standup notes", scope: { folders: ["journal"] } }),
    );

    expect(search.hybrid_search.mock.calls[0]?.[2]).toBe(15);
    expect(search.hybrid_search.mock.calls[0]?.[5]).toEqual({
      paths: [],
      prefixes: ["journal/"],
    });
    expect(search.search_blocks.mock.calls[0]?.[4]).toEqual({
      paths: [],
      prefixes: ["journal/"],
    });
  });

  it("resolves a note-only scope to an explicit path filter", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("journal/a.md", "A", "1", 0.9)],
        keyword_only: null,
      }),
    };
    const service = make_service({
      search,
      notes: { read_note: vi.fn().mockResolvedValue({ markdown: "Entry." }) },
    });

    await service.retrieve(
      request({ query: "standup notes", scope: { notes: ["journal/a.md"] } }),
    );

    expect(search.hybrid_search.mock.calls[0]?.[2]).toBe(15);
    expect(search.hybrid_search.mock.calls[0]?.[5]).toEqual({
      paths: ["journal/a.md"],
      prefixes: [],
    });
  });

  // A note scope and a tag scope are each resolved to explicit paths and
  // ANDed together; when they share nothing, the scope can never match, so
  // retrieval reports it without spending a search call on it.
  it("reports scope_filtered without searching when note and tag scopes cannot intersect", async () => {
    const search = {
      search_blocks: vi.fn(),
      hybrid_search: vi.fn(),
    };
    const tag_port = {
      get_notes_for_tag_prefix: vi.fn().mockResolvedValue(["other/b.md"]),
    };
    const service = make_service({ search, tag: tag_port });

    const outcome = await service.retrieve(
      request({
        query: "q",
        scope: { notes: ["projects/a.md"], tags: ["#active"] },
      }),
    );

    expect(outcome).toEqual({ status: "scope_filtered" });
    expect(search.hybrid_search).not.toHaveBeenCalled();
  });

  it("preserves pins without ordinary retrieval when note and tag scopes cannot intersect", async () => {
    const search = {
      suggest_wiki_links: vi.fn().mockResolvedValue([
        {
          kind: "existing",
          note: note_meta("pinned.md", "Pinned", "pin-id"),
        },
      ]),
      search_blocks: vi.fn(),
      hybrid_search: vi.fn(),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Pinned context." }),
    };
    const service = make_service({
      search,
      notes,
      tag: {
        get_notes_for_tag_prefix: vi.fn().mockResolvedValue(["other/b.md"]),
      },
    });

    const outcome = await service.retrieve(
      request({
        query: "q",
        pinned_titles: ["Pinned"],
        scope: { notes: ["projects/a.md"], tags: ["#active"] },
      }),
    );

    expect(outcome).toMatchObject({
      status: "hits",
      pinned: [
        {
          note_path: "pinned.md",
          title: "Pinned",
          markdown: "Pinned context.",
        },
      ],
      retrieved: [],
    });
    expect(notes.read_note).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      "pin-id",
    );
    expect(search.suggest_wiki_links).toHaveBeenCalledExactlyOnceWith(
      expect.any(String),
      "Pinned",
      50,
    );
    expect(search.hybrid_search).not.toHaveBeenCalled();
    expect(search.search_blocks).not.toHaveBeenCalled();
  });

  it("reads linked-source hits from the index instead of the filesystem", async () => {
    const linked_path = "@linked/papers/clustering.pdf";
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit(linked_path, "Clustering", "linked-1", 0.9)],
        keyword_only: null,
      }),
      get_indexed_body: vi
        .fn()
        .mockResolvedValue("Clustering is significant for high dimensions."),
    };
    const notes = {
      read_note: vi.fn().mockRejectedValue(new Error("No such file")),
    };
    const service = make_service({ search, notes });

    const outcome = await service.retrieve(
      request({ query: "is clustering significant?" }),
    );

    expect(search.get_indexed_body).toHaveBeenCalledWith(
      expect.anything(),
      linked_path,
    );
    expect(notes.read_note).not.toHaveBeenCalled();
    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.retrieved[0]?.markdown).toContain("high dimensions");
  });

  it.each([
    "papers/clustering.pdf",
    "books/clustering.epub",
    "pages/clustering.html",
    "boards/clustering.canvas",
    "data/clustering.txt",
    "papers/CLUSTERING.PDF",
  ])(
    "reads %s in the vault from the index, not from its file",
    async (path) => {
      const search = {
        search_blocks: vi.fn().mockResolvedValue([]),
        hybrid_search: vi.fn().mockResolvedValue({
          hits: [hit(path, "Clustering", path, 0.9)],
          keyword_only: null,
        }),
        get_indexed_body: vi.fn().mockResolvedValue("Extracted text."),
      };
      const notes = {
        read_note: vi
          .fn()
          .mockResolvedValue({ markdown: "%PDF-1.7 raw bytes" }),
      };
      const service = make_service({ search, notes });

      const outcome = await service.retrieve(request({ query: "clustering" }));

      expect(notes.read_note).not.toHaveBeenCalled();
      if (outcome.status !== "hits") throw new Error("expected hits");
      expect(outcome.retrieved[0]?.markdown).toBe("Extracted text.");
    },
  );

  it("reads a mentioned PDF from the index", async () => {
    const path = "papers/clustering.pdf";
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi
        .fn()
        .mockResolvedValue({ hits: [], keyword_only: null }),
      suggest_wiki_links: vi
        .fn()
        .mockResolvedValue([
          { kind: "existing", note: note_meta(path, "Clustering", path) },
        ]),
      get_indexed_body: vi.fn().mockResolvedValue("Extracted text."),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "%PDF-1.7 raw bytes" }),
    };
    const service = make_service({ search, notes });

    const outcome = await service.retrieve(
      request({ query: "clustering", pinned_titles: ["Clustering"] }),
    );

    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.pinned[0]?.markdown).toBe("Extracted text.");
  });

  it.each([
    {
      name: "says why an answer used keywords only",
      keyword_only: "model_loading",
      hits: [hit("a.md", "A", "1", 0.9)],
      blocks: () => Promise.reject(new Error("model not ready")),
      expected: { status: "hits", keyword_only: "model_loading" },
    },
    {
      name: "says why when keywords found nothing",
      keyword_only: "embeddings_disabled",
      hits: [],
      blocks: () => Promise.resolve([]),
      expected: { status: "empty", keyword_only: "embeddings_disabled" },
    },
    {
      name: "gives no reason when a section matched by vector",
      keyword_only: "model_loading",
      hits: [hit("a.md", "A", "1", 0.9)],
      blocks: () => Promise.resolve([block_hit("b.md", "B", "2", 0, 4, 0.1)]),
      expected: { status: "hits", keyword_only: undefined },
    },
    {
      name: "gives no reason when the model ranked the notes",
      keyword_only: null,
      hits: [hit("a.md", "A", "1", 0.9)],
      blocks: () => Promise.resolve([]),
      expected: { status: "hits", keyword_only: undefined },
    },
  ])("$name", async ({ keyword_only, hits, blocks, expected }) => {
    const service = make_service({
      search: {
        hybrid_search: vi.fn().mockResolvedValue({ hits, keyword_only }),
        search_blocks: vi.fn(blocks),
      },
      notes: { read_note: vi.fn().mockResolvedValue({ markdown: "Body." }) },
    });

    const outcome = await service.retrieve(request({ query: "q" }));

    expect(outcome).toMatchObject(expected);
  });

  it("drops a file that has no text in the index", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("img/photo.png", "photo.png", "1", 0.9)],
        keyword_only: null,
      }),
      get_indexed_body: vi.fn().mockResolvedValue(""),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "PNG raw bytes" }),
    };
    const service = make_service({ search, notes });

    const outcome = await service.retrieve(request({ query: "photo" }));

    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.retrieved).toEqual([]);
  });

  it("keeps hybrid keyword recall even when block search returns only unrelated sections", async () => {
    const search = {
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("notes/metaboloformer.md", "Metaboloformer", "1", 0.95)],
        keyword_only: null,
      }),
      search_blocks: vi
        .fn()
        .mockResolvedValue([
          block_hit("notes/other.md", "Other", "2", 0, 1, 0.2),
        ]),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({
        markdown: "Metaboloformer is a transformer model for metabolomics.",
      }),
    };
    const service = make_service({ search, notes });

    const outcome = await service.retrieve(
      request({ query: "what is metaboloformer" }),
    );

    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.retrieved.map((n) => n.note_path)).toContain(
      "notes/metaboloformer.md",
    );
    expect(outcome.retrieved.map((n) => n.note_path)).toContain(
      "notes/other.md",
    );
  });

  it("retrieves a note that only block search found, with its sections", async () => {
    const search = {
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("notes/keyword.md", "Keyword", "1", 0.9)],
        keyword_only: null,
      }),
      search_blocks: vi
        .fn()
        .mockResolvedValue([
          block_hit("notes/section.md", "Section", "2", 12, 20, 0.05),
        ]),
    };
    const service = make_service({
      search,
      notes: { read_note: vi.fn().mockResolvedValue({ markdown: "Body." }) },
    });

    const outcome = await service.retrieve(request({ query: "q" }));

    if (outcome.status !== "hits") throw new Error("expected hits");
    const found = outcome.retrieved.find(
      (n) => n.note_path === "notes/section.md",
    );
    expect(found?.source_tag).toBe("vector");
    expect(found?.sections).toEqual([{ start_line: 12, end_line: 20 }]);
  });

  it("asks both legs to leave out linked sources that are excluded from search", async () => {
    const search = {
      hybrid_search: vi
        .fn()
        .mockResolvedValue({ hits: [], keyword_only: null }),
      search_blocks: vi
        .fn()
        .mockResolvedValue([block_hit("notes/a.md", "A", "1", 0, 4, 0.1)]),
      get_indexed_body: vi.fn().mockResolvedValue("Linked body."),
    };
    const service = make_service({
      search,
      notes: { read_note: vi.fn().mockResolvedValue({ markdown: "Body." }) },
      include_linked_sources: () => false,
    });

    const outcome = await service.retrieve(request({ query: "clustering" }));

    expect(search.hybrid_search.mock.calls[0]?.[4]).toBe(false);
    expect(search.search_blocks.mock.calls[0]?.[5]).toBe(false);
    expect(search.get_indexed_body).not.toHaveBeenCalled();
    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.retrieved.map((n) => n.note_path)).toEqual(["notes/a.md"]);
  });

  it("restricts retrieved sources to the folder scope", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [
          hit("projects/a.md", "A", "1", 0.9),
          hit("archive/b.md", "B", "2", 0.8),
        ],
        keyword_only: null,
      }),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };
    const service = make_service({ search, notes });

    await service.retrieve(request({ scope: { folders: ["projects"] } }));

    const read_ids = notes.read_note.mock.calls.map(
      (call: unknown[]) => call[1] as string,
    );
    expect(read_ids).toEqual(["1"]);
  });

  it("restricts retrieved sources to the exact note in a note scope", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [
          hit("projects/a.md", "A", "1", 0.9),
          hit("projects/ab.md", "AB", "2", 0.8),
          hit("archive/a.md", "A elsewhere", "3", 0.7),
        ],
        keyword_only: null,
      }),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };
    const service = make_service({ search, notes });

    await service.retrieve(request({ scope: { notes: ["projects/a.md"] } }));

    const read_ids = notes.read_note.mock.calls.map(
      (call: unknown[]) => call[1] as string,
    );
    expect(read_ids).toEqual(["1"]);
  });

  // The difference between a note scope and a folder scope: a folder is a
  // prefix, a note is not. "projects/a.md" must not admit "projects/ab.md".
  it("does not let a note scope match a longer path that starts with it", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("projects/ab.md", "AB", "2", 0.8)],
        keyword_only: null,
      }),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };
    const service = make_service({ search, notes });

    const outcome = await service.retrieve(
      request({ query: "q", scope: { notes: ["projects/a"] } }),
    );

    expect(outcome).toEqual({ status: "scope_filtered" });
    expect(notes.read_note).not.toHaveBeenCalled();
  });

  it("reports scope_filtered when the scoped note is not among the hits", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("archive/b.md", "B", "2", 0.8)],
        keyword_only: null,
      }),
    };
    const service = make_service({ search });

    const outcome = await service.retrieve(
      request({ query: "q", scope: { notes: ["projects/a.md"] } }),
    );

    expect(outcome).toEqual({ status: "scope_filtered" });
  });

  it("intersects a note scope with a folder scope rather than widening", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("archive/a.md", "A", "1", 0.9)],
        keyword_only: null,
      }),
    };
    const service = make_service({ search });

    const outcome = await service.retrieve(
      request({
        query: "q",
        scope: { notes: ["archive/a.md"], folders: ["projects"] },
      }),
    );

    expect(outcome).toEqual({ status: "scope_filtered" });
  });

  it("restricts retrieved sources to notes carrying the tag scope", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [
          hit("projects/a.md", "A", "1", 0.9),
          hit("archive/b.md", "B", "2", 0.8),
        ],
        keyword_only: null,
      }),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };
    const tag_port = {
      get_notes_for_tag_prefix: vi.fn().mockResolvedValue(["projects/a.md"]),
    };
    const service = make_service({ search, notes, tag: tag_port });

    await service.retrieve(request({ scope: { tags: ["#active"] } }));

    expect(tag_port.get_notes_for_tag_prefix).toHaveBeenCalledWith(
      expect.anything(),
      "active",
    );
    const read_ids = notes.read_note.mock.calls.map(
      (call: unknown[]) => call[1] as string,
    );
    expect(read_ids).toEqual(["1"]);
  });

  it("restricts retrieved sources to the base view's note-set", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [
          hit("projects/a.md", "A", "1", 0.9),
          hit("archive/b.md", "B", "2", 0.8),
        ],
        keyword_only: null,
      }),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };
    const bases_port = {
      load_view: vi.fn().mockResolvedValue({
        query: { filters: [], sort: [], limit: 50, offset: 0 },
      }),
      query: vi.fn().mockResolvedValue({
        rows: [{ note: { path: "projects/a.md" } }],
        total: 1,
      }),
    };
    const service = make_service({ search, notes, bases: bases_port });

    await service.retrieve(
      request({ scope: { bases: ["views/active.base"] } }),
    );

    expect(bases_port.load_view).toHaveBeenCalledWith(
      expect.anything(),
      "views/active.base",
    );
    const read_ids = notes.read_note.mock.calls.map(
      (call: unknown[]) => call[1] as string,
    );
    expect(read_ids).toEqual(["1"]);
  });

  it("raises the base query limit so a small saved-view page size cannot truncate the note-set", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("projects/a.md", "A", "1", 0.9)],
        keyword_only: null,
      }),
    };
    const bases_port = {
      load_view: vi.fn().mockResolvedValue({
        query: { filters: [], sort: [], limit: 5, offset: 10 },
      }),
      query: vi.fn().mockResolvedValue({
        rows: [{ note: { path: "projects/a.md" } }],
        total: 1,
      }),
    };
    const service = make_service({
      search,
      notes: { read_note: vi.fn().mockResolvedValue({ markdown: "Body." }) },
      bases: bases_port,
    });

    await service.retrieve(
      request({ scope: { bases: ["views/active.base"] } }),
    );

    expect(bases_port.query).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ limit: 10000, offset: 0 }),
    );
  });

  it("keeps a hit matched by any of several folder scopes", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [
          hit("projects/a.md", "A", "1", 0.9),
          hit("archive/b.md", "B", "2", 0.8),
          hit("other/c.md", "C", "3", 0.7),
        ],
        keyword_only: null,
      }),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };
    const service = make_service({ search, notes });

    await service.retrieve(
      request({ scope: { folders: ["projects", "archive"] } }),
    );

    const read_ids = notes.read_note.mock.calls.map(
      (call: unknown[]) => call[1] as string,
    );
    expect(read_ids).toEqual(["1", "2"]);
  });

  it("intersects folder and tag scopes across categories", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [
          hit("projects/a.md", "A", "1", 0.9),
          hit("projects/b.md", "B", "2", 0.8),
          hit("archive/c.md", "C", "3", 0.7),
        ],
        keyword_only: null,
      }),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };
    const tag_port = {
      get_notes_for_tag_prefix: vi
        .fn()
        .mockResolvedValue(["projects/b.md", "archive/c.md"]),
    };
    const service = make_service({ search, notes, tag: tag_port });

    await service.retrieve(
      request({ scope: { folders: ["projects"], tags: ["active"] } }),
    );

    const read_ids = notes.read_note.mock.calls.map(
      (call: unknown[]) => call[1] as string,
    );
    expect(read_ids).toEqual(["2"]);
  });

  it("never calls scope ports when scope arrays are empty", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("projects/a.md", "A", "1", 0.9)],
        keyword_only: null,
      }),
    };
    const tag_port = { get_notes_for_tag_prefix: vi.fn() };
    const bases_port = { load_view: vi.fn(), query: vi.fn() };
    const service = make_service({
      search,
      notes: { read_note: vi.fn().mockResolvedValue({ markdown: "Body." }) },
      tag: tag_port,
      bases: bases_port,
    });

    await service.retrieve(
      request({ scope: { folders: [], tags: [], bases: [] } }),
    );

    expect(tag_port.get_notes_for_tag_prefix).not.toHaveBeenCalled();
    expect(bases_port.load_view).not.toHaveBeenCalled();
    expect(bases_port.query).not.toHaveBeenCalled();
  });

  it("reports scope_failed and reads nothing when a base view fails to load", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("projects/a.md", "A", "1", 0.9)],
        keyword_only: null,
      }),
    };
    const notes = { read_note: vi.fn() };
    const bases_port = {
      load_view: vi.fn().mockRejectedValue(new Error("missing view")),
      query: vi.fn(),
    };
    const service = make_service({ search, notes, bases: bases_port });

    const outcome = await service.retrieve(
      request({ scope: { bases: ["views/missing.base"] } }),
    );

    expect(outcome).toEqual({ status: "scope_failed", scope_label: "base" });
    expect(notes.read_note).not.toHaveBeenCalled();
  });

  it("reports scope_failed rather than widening when a tag scope lookup throws", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("projects/a.md", "A", "1", 0.9)],
        keyword_only: null,
      }),
    };
    const notes = { read_note: vi.fn() };
    const tag_port = {
      get_notes_for_tag_prefix: vi
        .fn()
        .mockRejectedValue(new Error("index down")),
    };
    const service = make_service({ search, notes, tag: tag_port });

    const outcome = await service.retrieve(
      request({ scope: { tags: ["#active"] } }),
    );

    expect(outcome).toEqual({ status: "scope_failed", scope_label: "tag" });
    expect(notes.read_note).not.toHaveBeenCalled();
  });

  it("reports scope_filtered when raw retrieval had hits but the scope removed them all", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("archive/b.md", "B", "2", 0.8)],
        keyword_only: null,
      }),
    };
    const notes = { read_note: vi.fn() };
    const service = make_service({ search, notes });

    const outcome = await service.retrieve(
      request({ query: "q", scope: { folders: ["projects"] } }),
    );

    expect(outcome).toEqual({ status: "scope_filtered" });
    expect(notes.read_note).not.toHaveBeenCalled();
  });

  it("reports empty when a scoped retrieval had no raw hits at all", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi
        .fn()
        .mockResolvedValue({ hits: [], keyword_only: null }),
    };
    const service = make_service({ search });

    const outcome = await service.retrieve(
      request({ query: "q", scope: { folders: ["projects"] } }),
    );

    expect(outcome).toEqual({ status: "empty" });
  });

  it("reports search_failed when retrieval throws", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockRejectedValue(new Error("index offline")),
    };
    const service = make_service({ search });

    const outcome = await service.retrieve(request({ query: "q" }));

    expect(outcome).toEqual({ status: "search_failed" });
  });

  it("reports no_vault when there is no active vault", async () => {
    const service = make_service({
      search: { search_blocks: vi.fn(), hybrid_search: vi.fn() },
      vault_store: new VaultStore(),
    });

    const outcome = await service.retrieve(request({ query: "q" }));

    expect(outcome).toEqual({ status: "no_vault" });
  });

  it("drops a note that cannot be read rather than returning it empty", async () => {
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi.fn().mockResolvedValue({
        hits: [hit("notes/a.md", "A", "1", 0.9)],
        keyword_only: null,
      }),
    };
    const notes = {
      read_note: vi.fn().mockRejectedValue(new Error("gone")),
    };
    const service = make_service({ search, notes });

    const outcome = await service.retrieve(request({ query: "q" }));

    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.pinned).toEqual([]);
    expect(outcome.retrieved).toEqual([]);
  });

  it("reads every requested note when forty or more hits come back", async () => {
    const hits = Array.from({ length: 45 }, (_, i) =>
      hit(`notes/n${String(i)}.md`, `N${String(i)}`, String(i), 1 - i / 100),
    );
    const search = {
      search_blocks: vi.fn().mockResolvedValue([]),
      hybrid_search: vi
        .fn()
        .mockResolvedValue({ hits: hits, keyword_only: null }),
    };
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };
    const service = make_service({ search, notes });

    const outcome = await service.retrieve(request({ query: "q", limit: 40 }));

    expect(notes.read_note).toHaveBeenCalledTimes(40);
    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.retrieved).toHaveLength(40);
  });

  it("reads up to fifteen notes when the request uses the default limit", async () => {
    const hits = Array.from({ length: 20 }, (_, i) =>
      hit(`notes/n${String(i)}.md`, `N${String(i)}`, String(i), 1 - i / 100),
    );
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };
    const service = make_service({
      search: {
        search_blocks: vi.fn().mockResolvedValue([]),
        hybrid_search: vi
          .fn()
          .mockResolvedValue({ hits: hits, keyword_only: null }),
      },
      notes,
    });

    const outcome = await service.retrieve(request({ query: "q" }));

    expect(notes.read_note).toHaveBeenCalledTimes(15);
    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.retrieved).toHaveLength(15);
  });

  it("keeps every matching section from the same note", async () => {
    const service = make_service({
      search: {
        hybrid_search: vi.fn().mockResolvedValue({
          hits: [hit("notes/a.md", "A", "1", 0.9)],
          keyword_only: null,
        }),
        search_blocks: vi
          .fn()
          .mockResolvedValue([
            block_hit("notes/a.md", "A", "1", 2, 4, 0.1),
            block_hit("notes/a.md", "A", "1", 8, 10, 0.2),
          ]),
      },
      notes: { read_note: vi.fn().mockResolvedValue({ markdown: "Body." }) },
    });

    const outcome = await service.retrieve(request({ query: "q" }));

    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.retrieved).toHaveLength(1);
    expect(outcome.retrieved[0]?.sections).toEqual([
      { start_line: 2, end_line: 4 },
      { start_line: 8, end_line: 10 },
    ]);
  });

  it("assigns the same retrieved ids however search orders equally scored hits", async () => {
    const a = hit("notes/a.md", "A", "1", 0.5);
    const b = hit("notes/b.md", "B", "2", 0.5);
    const notes = {
      read_note: vi.fn().mockResolvedValue({ markdown: "Body." }),
    };

    async function ids_for(order: HybridSearchHit[]) {
      const service = make_service({
        search: {
          search_blocks: vi.fn().mockResolvedValue([]),
          hybrid_search: vi
            .fn()
            .mockResolvedValue({ hits: order, keyword_only: null }),
        },
        notes,
      });
      const outcome = await service.retrieve(request({ query: "q" }));
      if (outcome.status !== "hits") throw new Error("expected hits");
      return outcome.retrieved.map((n) => n.id);
    }

    expect(await ids_for([a, b])).toEqual(await ids_for([b, a]));
  });

  function hit_with_section(
    base: HybridSearchHit,
    start_line: number,
    end_line: number,
  ): HybridSearchHit {
    return { ...base, matched_section: { start_line, end_line } };
  }

  async function retrieve_ranked(
    notes: HybridSearchHit[],
    blocks: BlockSectionHit[],
  ) {
    const service = make_service({
      search: {
        hybrid_search: vi
          .fn()
          .mockResolvedValue({ hits: notes, keyword_only: null }),
        search_blocks: vi.fn().mockResolvedValue(blocks),
      },
      notes: { read_note: vi.fn().mockResolvedValue({ markdown: "Body." }) },
    });
    const outcome = await service.retrieve(request({ query: "q" }));
    if (outcome.status !== "hits") throw new Error("expected hits");
    return outcome.retrieved;
  }

  it("ranks the best note above a long note with several weaker sections", async () => {
    const retrieved = await retrieve_ranked(
      [
        hit("best.md", "Best", "1", 2 / 61),
        hit("long.md", "Long", "2", 2 / 70),
      ],
      [
        block_hit("best.md", "Best", "1", 0, 9, 0.1),
        ...[1, 2, 3, 4, 5, 6].map((n) =>
          block_hit("long.md", "Long", "2", n * 10, n * 10 + 9, 0.1 + n / 100),
        ),
      ],
    );

    expect(retrieved.map((n) => n.note_path)).toEqual(["best.md", "long.md"]);
    expect(retrieved[1]?.sections).toHaveLength(6);
  });

  it("ranks blocks by distinct note, not by the sections in front of them", async () => {
    const retrieved = await retrieve_ranked(
      [],
      [
        block_hit("long.md", "Long", "1", 0, 9, 0.1),
        block_hit("long.md", "Long", "1", 10, 19, 0.2),
        block_hit("next.md", "Next", "2", 0, 9, 0.3),
      ],
    );

    expect(retrieved.map((n) => [n.note_path, n.score])).toEqual([
      ["long.md", 1 / 61],
      ["next.md", 1 / 62],
    ]);
  });

  it("puts the section that matched the words before the sections found by vector", async () => {
    const [note] = await retrieve_ranked(
      [hit_with_section(hit("a.md", "A", "1", 0.03), 40, 42)],
      [
        block_hit("a.md", "A", "1", 2, 30, 0.1),
        block_hit("a.md", "A", "1", 50, 60, 0.2),
      ],
    );

    expect(note?.sections).toEqual([
      { start_line: 40, end_line: 42 },
      { start_line: 2, end_line: 30 },
      { start_line: 50, end_line: 60 },
    ]);
  });

  it("lists a section once when the words and the vector both found it", async () => {
    const [note] = await retrieve_ranked(
      [hit_with_section(hit("a.md", "A", "1", 0.03), 8, 10)],
      [
        block_hit("a.md", "A", "1", 2, 4, 0.1),
        block_hit("a.md", "A", "1", 8, 10, 0.2),
      ],
    );

    expect(note?.sections).toEqual([
      { start_line: 8, end_line: 10 },
      { start_line: 2, end_line: 4 },
    ]);
  });

  it("keeps the whole note when only its words matched", async () => {
    const [note] = await retrieve_ranked(
      [hit_with_section(hit("a.md", "A", "1", 0.03), 8, 10)],
      [],
    );

    expect(note?.sections).toEqual([]);
  });
});

describe("RetrievalService.check_readiness", () => {
  it("reports unavailable with the reason when the status check throws", async () => {
    const service = make_service({
      search: {
        get_embedding_status: vi.fn().mockRejectedValue(new Error("boom")),
      },
    });

    await expect(service.check_readiness()).resolves.toEqual({
      state: "unavailable",
      reason: "boom",
    });
  });

  it("reports ready when the index is fully embedded", async () => {
    const service = make_service({
      search: {
        get_embedding_status: vi.fn().mockResolvedValue({
          total_notes: 5,
          embedded_notes: 5,
          eligible_notes: 5,
          embedded_eligible_notes: 5,
          skipped_notes: 0,
          embed_attempt_completed: true,
          embedding_enabled: true,
          model_version: "v1",
          is_embedding: false,
        }),
      },
    });

    await expect(service.check_readiness()).resolves.toEqual({
      state: "ready",
    });
  });
});
