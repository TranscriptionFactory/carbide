import { beforeEach, describe, expect, it, vi } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchService } from "$lib/features/search";
import { create_search_tauri_adapter } from "$lib/features/search/adapters/search_tauri_adapter";
import { VaultStore } from "$lib/features/vault";
import { create_test_vault } from "../helpers/test_fixtures";

const { tauri_invoke_mock } = vi.hoisted(() => ({
  tauri_invoke_mock: vi.fn(),
}));

vi.mock("$lib/shared/adapters/tauri_invoke", () => ({
  tauri_invoke: tauri_invoke_mock,
}));

function hit(path: string, line?: number) {
  return {
    note: { id: path, path, title: path, name: path, mtime_ms: 1 },
    score: 1,
    snippet: "text",
    source: "fts",
    ...(line === undefined ? {} : { line }),
  };
}

const HITS = [hit("first.md", 0), hit("deep.md", 41), hit("name.md")];

function make_service() {
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  return new SearchService(
    create_search_tauri_adapter(),
    vault_store,
    new OpStore(),
    () => 1,
  );
}

describe("the line of a search hit", () => {
  beforeEach(() => {
    tauri_invoke_mock.mockImplementation((command: string) =>
      Promise.resolve(
        command === "hybrid_search"
          ? { hits: HITS, keyword_only: null }
          : command === "index_search"
            ? HITS
            : [],
      ),
    );
  });

  it.each([true, false])(
    "stays on the omnibar item (semantic search: %s)",
    async (semantic) => {
      const { items } = await make_service().search_omnibar("text", semantic);

      const lines = Object.fromEntries(
        items.flatMap((item) =>
          item.kind === "note" ? [[item.note.path, item.line]] : [],
        ),
      );
      expect(lines).toEqual({
        "first.md": 0,
        "deep.md": 41,
        "name.md": undefined,
      });
    },
  );
});
