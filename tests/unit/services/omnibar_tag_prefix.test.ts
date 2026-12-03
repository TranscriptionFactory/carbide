import { describe, expect, it, vi } from "vitest";
import { SearchService } from "$lib/features/search/application/search_service";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import type { TagPort } from "$lib/features/tags/ports";
import { create_test_vault } from "../helpers/test_fixtures";

function make_service(tags: Record<string, string[]>) {
  const tags_port: TagPort = {
    list_all_tags: vi.fn().mockResolvedValue(
      Object.entries(tags).map(([tag, paths]) => ({
        tag,
        count: paths.length,
        promoted: false,
      })),
    ),
    get_notes_for_tag: vi.fn().mockResolvedValue([]),
    get_notes_for_tag_prefix: vi
      .fn()
      .mockImplementation((_vault: string, tag: string) =>
        Promise.resolve(
          Object.entries(tags)
            .filter(([name]) => name.startsWith(tag))
            .flatMap(([, paths]) => paths),
        ),
      ),
  };
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const service = new SearchService(
    {} as never,
    vault_store,
    new OpStore(),
    () => 1,
    () => true,
    {} as never,
    undefined,
    undefined,
    tags_port,
    {} as never,
  );
  return { service, tags_port };
}

describe("omnibar # tag prefix", () => {
  it("lists tags by descending count for a bare #", async () => {
    const { service } = make_service({
      a: ["x.md"],
      b: ["y.md", "z.md"],
    });
    const result = await service.search_omnibar("#");
    expect(result.domain).toBe("tags");
    expect(result.items).toEqual([
      { kind: "tag", tag: "b", count: 2 },
      { kind: "tag", tag: "a", count: 1 },
    ]);
  });

  it("returns notes carrying a tag that starts with the text", async () => {
    const { service, tags_port } = make_service({
      projects: ["docs/alpha.md"],
      "projects/beta": ["docs/beta.md"],
      other: ["docs/other.md"],
    });
    const result = await service.search_omnibar("#proj");
    expect(tags_port.get_notes_for_tag_prefix).toHaveBeenCalledWith(
      expect.anything(),
      "proj",
    );
    const paths = result.items.map((item) =>
      item.kind === "note" ? item.note.path : null,
    );
    expect(paths).toEqual(["docs/alpha.md", "docs/beta.md"]);
  });

  it("returns no items when nothing matches", async () => {
    const { service } = make_service({ rust: ["a.md"] });
    const result = await service.search_omnibar("#zzzz");
    expect(result.items).toEqual([]);
  });
});
