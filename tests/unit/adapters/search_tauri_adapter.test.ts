import hybrid_search_responses from "../../fixtures/hybrid_search_responses.json";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { create_search_tauri_adapter } from "$lib/features/search/adapters/search_tauri_adapter";
import { as_vault_id } from "$lib/shared/types/ids";
import type { SearchQuery } from "$lib/shared/types/search";

const { tauri_invoke_mock } = vi.hoisted(() => ({
  tauri_invoke_mock: vi.fn().mockResolvedValue([]),
}));

vi.mock("$lib/shared/adapters/tauri_invoke", () => ({
  tauri_invoke: tauri_invoke_mock,
}));

const QUERY: SearchQuery = {
  raw: "foo",
  text: "foo",
  scope: "all",
  domain: "notes",
};

describe("search_tauri_adapter.search_notes", () => {
  beforeEach(() => {
    tauri_invoke_mock.mockClear();
    tauri_invoke_mock.mockResolvedValue([]);
  });

  it("forwards the requested limit to the index_search payload", async () => {
    const adapter = create_search_tauri_adapter();

    await adapter.search_notes(as_vault_id("vault-1"), QUERY, 200);

    expect(tauri_invoke_mock).toHaveBeenCalledWith("index_search", {
      vaultId: "vault-1",
      query: QUERY,
      limit: 200,
      includeLinked: true,
    });
  });

  it("forwards the default limit when none is supplied", async () => {
    const adapter = create_search_tauri_adapter();

    await adapter.search_notes(as_vault_id("vault-1"), QUERY);

    expect(tauri_invoke_mock).toHaveBeenCalledWith("index_search", {
      vaultId: "vault-1",
      query: QUERY,
      limit: 50,
      includeLinked: true,
    });
  });

  it("forwards the linked-source exclusion to the index_search payload", async () => {
    const adapter = create_search_tauri_adapter();

    await adapter.search_notes(as_vault_id("vault-1"), QUERY, 50, false);

    expect(tauri_invoke_mock).toHaveBeenCalledWith("index_search", {
      vaultId: "vault-1",
      query: QUERY,
      limit: 50,
      includeLinked: false,
    });
  });
});

// The blurb is what the AI vault context renders for a related note. It used to
// be absent from every index-sourced note, and passing that `undefined` on made
// the context assembler throw on `block.text.trim()`.
describe("search_tauri_adapter note metadata", () => {
  const INDEX_META = {
    id: "notes/a.md",
    path: "notes/a.md",
    title: "A",
    name: "a",
    mtime_ms: 1,
    ctime_ms: 0,
    size_bytes: 10,
    file_type: null,
  };

  beforeEach(() => {
    tauri_invoke_mock.mockClear();
  });

  it("defaults a missing blurb to an empty string on link snapshots", async () => {
    tauri_invoke_mock.mockResolvedValue({
      backlinks: [INDEX_META],
      outlinks: [INDEX_META],
      orphan_links: [],
      attachments: [],
    });
    const adapter = create_search_tauri_adapter();

    const snapshot = await adapter.get_note_links_snapshot(
      as_vault_id("vault-1"),
      "notes/b.md",
    );

    expect(snapshot.backlinks[0]?.blurb).toBe("");
    expect(snapshot.outlinks[0]?.blurb).toBe("");
  });

  it("defaults a missing blurb to an empty string on similar notes", async () => {
    tauri_invoke_mock.mockResolvedValue([{ note: INDEX_META, distance: 0.2 }]);
    const adapter = create_search_tauri_adapter();

    const hits = await adapter.find_similar_notes(
      as_vault_id("vault-1"),
      "notes/b.md",
    );

    expect(hits[0]?.note.blurb).toBe("");
  });

  it("forwards the indexed blurb when the row has one", async () => {
    const gist = "Combining BM25 with dense vectors improves recall.";
    tauri_invoke_mock.mockResolvedValue({
      backlinks: [{ ...INDEX_META, blurb: gist }],
      outlinks: [],
      orphan_links: [],
      attachments: [],
    });
    const adapter = create_search_tauri_adapter();

    const snapshot = await adapter.get_note_links_snapshot(
      as_vault_id("vault-1"),
      "notes/b.md",
    );

    expect(snapshot.backlinks[0]?.blurb).toBe(gist);
  });
});

describe("search_tauri_adapter.hybrid_search", () => {
  it("passes the matched section of a hit through", async () => {
    const note = {
      id: "a.md",
      path: "a.md",
      title: "A",
      name: "a",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: 0,
      blurb: "",
    };
    tauri_invoke_mock.mockResolvedValue({
      hits: [
        {
          note,
          score: 0.03,
          snippet: null,
          source: "fts",
          matched_section: { start_line: 7, end_line: 9 },
        },
        { note, score: 0.02, snippet: null, source: "vector" },
      ],
      keyword_only: null,
    });

    const { hits } = await create_search_tauri_adapter().hybrid_search(
      as_vault_id("vault-1"),
      QUERY,
    );

    expect(hits.map((hit) => hit.matched_section)).toEqual([
      { start_line: 7, end_line: 9 },
      undefined,
    ]);
  });

  it.each(hybrid_search_responses)(
    "passes the keyword-only reason $keyword_only of the Rust response through",
    async (wire) => {
      tauri_invoke_mock.mockResolvedValue(wire);

      const response = await create_search_tauri_adapter().hybrid_search(
        as_vault_id("vault-1"),
        QUERY,
      );

      expect(response).toEqual({ hits: [], keyword_only: wire.keyword_only });
    },
  );
});

describe("search_tauri_adapter block search", () => {
  const NOTE = {
    id: "log.md",
    path: "log.md",
    title: "Log",
    name: "log",
    mtime_ms: 1,
    ctime_ms: 0,
    size_bytes: 10,
    blurb: "",
  };
  const SECTION = {
    note: NOTE,
    heading_id: "h-2-work-0",
    heading: "Work",
    start_line: 4,
    end_line: 400,
    distance: 0.2,
  };

  beforeEach(() => {
    tauri_invoke_mock.mockReset();
  });

  it("keeps the matched lines of a long section", async () => {
    tauri_invoke_mock.mockResolvedValue([
      { ...SECTION, matched_lines: { start_line: 200, end_line: 209 } },
      SECTION,
    ]);

    const hits = await create_search_tauri_adapter().search_blocks(
      as_vault_id("vault-1"),
      "work",
    );

    expect(hits.map((hit) => hit.matched_lines)).toEqual([
      { start_line: 200, end_line: 209 },
      undefined,
    ]);
  });

  it.each([
    { given: undefined, sent: true },
    { given: true, sent: true },
    { given: false, sent: false },
  ])(
    "sends includeLinked $sent when the caller gives $given",
    async ({ given, sent }) => {
      tauri_invoke_mock.mockResolvedValue([]);

      await create_search_tauri_adapter().search_blocks(
        as_vault_id("vault-1"),
        "work",
        5,
        null,
        null,
        given,
      );

      expect(tauri_invoke_mock).toHaveBeenCalledWith("search_blocks", {
        vaultId: "vault-1",
        query: "work",
        limit: 5,
        dateRange: null,
        scope: null,
        includeLinked: sent,
      });
    },
  );
});
