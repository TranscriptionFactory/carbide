import { describe, expect, it, vi } from "vitest";
import { SearchService } from "$lib/features/search/application/search_service";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import type { ScopeFilter, SearchQuery } from "$lib/shared/types/search";
import { create_test_note, create_test_vault } from "../helpers/test_fixtures";

const FOLDER_HITS = ["Work/one.md", "Work/deep/two.md"];

function in_filter_folder(path: string, filter: string | undefined) {
  if (!filter) return true;
  const folder = path.slice(0, path.lastIndexOf("/") + 1);
  return folder.toLowerCase().includes(filter.toLowerCase());
}

function harness(outside: string[]) {
  const ranked = [...outside, ...FOLDER_HITS];
  const hit = (path: string) => ({
    note: create_test_note(path.replace(/\.md$/, ""), path),
    score: 1,
  });
  const search_notes = vi.fn(
    (_vault: string, query: SearchQuery, limit: number) =>
      Promise.resolve(
        ranked
          .filter((path) => in_filter_folder(path, query.path_filter))
          .slice(0, limit)
          .map(hit),
      ),
  );
  const hybrid_search = vi.fn(
    (
      _vault: string,
      _query: SearchQuery,
      limit: number,
      _range: unknown,
      _linked: boolean,
      scope?: ScopeFilter,
    ) =>
      Promise.resolve(
        ranked
          .filter(
            (path) => !scope || scope.prefixes.some((p) => path.startsWith(p)),
          )
          .slice(0, limit)
          .map((path) => ({ ...hit(path), source: "fts" })),
      ),
  );
  const query_sections = vi.fn(
    (_vault: string, _filter: { path_prefix?: string }) => Promise.resolve([]),
  );
  const bases_query = vi.fn(
    (_vault: string, query: { limit: number; offset: number }) =>
      Promise.resolve({
        rows: ranked
          .slice(query.offset, query.offset + query.limit)
          .map((path) => ({ note: hit(path).note })),
        total: ranked.length,
      }),
  );
  const index = {
    list_note_paths_by_prefix: (_vault: string, prefix: string) =>
      Promise.resolve(ranked.filter((path) => path.startsWith(prefix))),
  };
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const service = new SearchService(
    { search_notes, hybrid_search, query_sections } as never,
    vault_store,
    new OpStore(),
    () => 1,
    () => false,
    index as never,
    undefined,
    undefined,
    { list_all_tags: () => Promise.resolve([]) } as never,
    { query: bases_query } as never,
  );
  const search = async (query: string, semantic: boolean, folder = "Work") => {
    const result = await service.search_omnibar(query, semantic, true, folder);
    return result.items
      .flatMap((item) => (item.kind === "note" ? [item.note.path] : []))
      .sort();
  };
  return { search, search_notes, hybrid_search, query_sections };
}

function crowd(folder: string, count: number) {
  return Array.from({ length: count }, (_, i) => `${folder}/n${String(i)}.md`);
}

describe("search in a folder", () => {
  it.each([
    ["semantic search", "common", true],
    ["full-text search", "common", false],
    ["a title: search", "title:common", false],
    ["a structured query", 'with "common"', true],
    ["a property query", "with status = open", true],
  ])(
    "finds the folder's matches behind better matches elsewhere with %s",
    async (_name, query, semantic) => {
      const h = harness(crowd("Other", 400));
      expect(await h.search(query, semantic)).toEqual([...FOLDER_HITS].sort());
    },
  );

  it("is not hidden by a folder whose name contains the scope", async () => {
    const h = harness(crowd("Homework", 400));
    expect(await h.search("common", false)).toEqual([...FOLDER_HITS].sort());
  });

  it("keeps the user's own path: filter", async () => {
    const h = harness(crowd("Other", 400));
    expect(await h.search("path:deep common", false)).toEqual([
      "Work/deep/two.md",
    ]);
  });

  it("limits the results to 20 and does not repeat a full request", async () => {
    const h = harness(crowd("Work/many", 60));
    expect(await h.search("common", false)).toHaveLength(20);
    expect(h.search_notes).toHaveBeenCalledTimes(1);
  });

  it("lists nothing for an operator with no text", async () => {
    const h = harness([]);
    await h.search("title:", false);
    expect(h.search_notes.mock.calls[0]?.[1].path_filter).toBeUndefined();
  });

  it.each([
    ['sections in "Work/deep" and named "x"', "Work", "Work/deep/"],
    ['sections named "x"', "Work", "Work/"],
    ['sections in "Work" and named "x"', "Work/deep", "Work/deep/"],
    ['sections in "Other" and named "x"', "Work", "Other/"],
  ])("narrows the section scan of %s in %s", async (query, folder, prefix) => {
    const h = harness([]);
    await h.search(query, true, folder);
    expect(h.query_sections.mock.calls[0]?.[1].path_prefix).toBe(prefix);
  });
});
