import { describe, expect, it, vi } from "vitest";
import { RetrievalService } from "$lib/features/rag";
import { parse_mentions, to_retrieval_scope } from "$lib/features/assistant";
import { VaultStore } from "$lib/features/vault";
import type { KeywordOnlyReason } from "$lib/shared/types/search";
import { create_test_vault } from "../helpers/test_fixtures";

function note_meta(path: string, title: string) {
  return {
    id: path,
    path,
    name: (path.split("/").at(-1) ?? path).replace(/\.[^.]+$/, ""),
    title,
    blurb: "",
    mtime_ms: 0,
    ctime_ms: 0,
    size_bytes: 100,
    file_type: "md",
  };
}

type Suggested = [path: string, title: string];

function make(input: {
  suggested?: Suggested[];
  found?: string[];
  blocks?: string[];
  keyword_only?: KeywordOnlyReason;
  tagged?: { exact: string[]; prefix: string[] };
  include_linked?: boolean;
}) {
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const search = {
    hybrid_search: vi.fn().mockResolvedValue({
      hits: (input.found ?? []).map((path) => ({
        note: note_meta(path, path),
        score: 0.03,
        source: "fts",
      })),
      keyword_only: input.keyword_only ?? null,
    }),
    // The index applies `include_linked` and the limit, in that sequence.
    search_blocks: vi.fn((...args: unknown[]) =>
      Promise.resolve(
        (input.blocks ?? [])
          .filter((path) => args[5] !== false || !path.startsWith("@linked/"))
          .slice(0, Number(args[2]))
          .map((path, rank) => ({
            note: note_meta(path, path),
            heading_id: "h",
            heading: "H",
            start_line: 0,
            end_line: 1,
            distance: rank / 100,
          })),
      ),
    ),
    suggest_wiki_links: vi.fn((_vault: unknown, _name: string, limit: number) =>
      Promise.resolve(
        (input.suggested ?? []).slice(0, limit).map(([path, title]) => ({
          kind: "existing",
          note: note_meta(path, title),
          score: 1,
        })),
      ),
    ),
    get_indexed_body: vi.fn().mockResolvedValue("Linked body."),
  };
  const service = new RetrievalService(
    search as never,
    { read_note: vi.fn().mockResolvedValue({ markdown: "Body." }) } as never,
    vault_store,
    {
      get_notes_for_tag: () => Promise.resolve(input.tagged?.exact ?? []),
      get_notes_for_tag_prefix: () =>
        Promise.resolve(input.tagged?.prefix ?? []),
    } as never,
    {} as never,
    () => input.include_linked ?? true,
  );
  return { service, search };
}

function request(overrides: Record<string, unknown> = {}) {
  return {
    query: "What are the costs?",
    pinned_titles: [],
    boost_paths: [],
    ...overrides,
  };
}

async function pinned(
  mention: string,
  suggested: Suggested[],
): Promise<{ paths: string[]; unread: string[] }> {
  const outcome = await make({ suggested }).service.retrieve(
    request({ pinned_titles: [mention] }),
  );
  return {
    paths:
      outcome.status === "hits"
        ? outcome.pinned.map((note) => note.note_path)
        : [],
    unread: ("unread_mentions" in outcome && outcome.unread_mentions) || [],
  };
}

describe("a mention resolves only to the note that it names", () => {
  it.each<[string, string, Suggested[], string]>([
    [
      "its path",
      "work/plan.md",
      [
        ["home/work/plan.md", "Plan"],
        ["work/plan.md", "Plan"],
      ],
      "work/plan.md",
    ],
    [
      "its path without the extension",
      "work/plan",
      [
        ["work/plans.md", "Plans"],
        ["work/plan.md", "The plan"],
      ],
      "work/plan.md",
    ],
    [
      "its title in another case",
      "the plan",
      [
        ["a.md", "The planning"],
        ["b.md", "The Plan"],
      ],
      "b.md",
    ],
    [
      "its file name",
      "Plan",
      [
        ["work/planning.md", "Planning"],
        ["work/plan.md", "Goals for the year"],
      ],
      "work/plan.md",
    ],
    [
      "its file name with the extension",
      "plan.md",
      [["work/plan.md", "Goals for the year"]],
      "work/plan.md",
    ],
    [
      "a name in the other Unicode form",
      "Cafe\u0301",
      [["caf\u00e9.md", "Caf\u00e9"]],
      "caf\u00e9.md",
    ],
    [
      "a path before a title that is the same text",
      "a/b",
      [
        ["other.md", "a/b"],
        ["a/b.md", "B"],
      ],
      "a/b.md",
    ],
  ])("by %s", async (_name, mention, suggested, expected) => {
    expect(await pinned(mention, suggested)).toEqual({
      paths: [expected],
      unread: [],
    });
  });

  it.each<[string, string, Suggested[]]>([
    ["starts with it", "Plan", [["planning.md", "Planning"]]],
    ["contains it", "spec", [["notes/x.md", "Project spec"]]],
    [
      "has the same file name in another folder",
      "work/plan.md",
      [["home/plan.md", "Plan"]],
    ],
  ])("and to no note whose name only %s", async (_name, mention, suggested) => {
    expect(await pinned(mention, suggested)).toEqual({
      paths: [],
      unread: [mention],
    });
  });

  it("finds a picked note from the text of the composer", async () => {
    const { mentions } = parse_mentions("Read @[notes/a\\]b.md].");

    expect(await pinned(mentions[0] ?? "", [["notes/a]b.md", "a]b"]])).toEqual({
      paths: ["notes/a]b.md"],
      unread: [],
    });
  });
});

describe("a tag scope", () => {
  it("includes the notes of nested tags", async () => {
    const { service, search } = make({
      found: ["top.md", "nested.md", "other.md"],
      tagged: { exact: ["top.md"], prefix: ["top.md", "nested.md"] },
    });

    const outcome = await service.retrieve(
      request({ scope: to_retrieval_scope({ tags: ["project"] }) }),
    );

    expect(search.hybrid_search.mock.calls[0]?.[5]).toEqual({
      paths: ["top.md", "nested.md"],
      prefixes: [],
    });
    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.retrieved.map((note) => note.note_path).sort()).toEqual([
      "nested.md",
      "top.md",
    ]);
  });
});

describe("linked sources that are not included in the search", () => {
  it("take no place of a vault section", async () => {
    const linked = Array.from(
      { length: 15 },
      (_, n) => `@linked/papers/${String(n)}.md`,
    );
    const { service } = make({
      blocks: [...linked, "notes/a.md"],
      include_linked: false,
    });

    const outcome = await service.retrieve(request());

    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.retrieved.map((note) => note.note_path)).toEqual([
      "notes/a.md",
    ]);
  });

  it("are searched when the setting includes them", async () => {
    const { service } = make({ blocks: ["@linked/papers/1.md"] });

    const outcome = await service.retrieve(request());

    if (outcome.status !== "hits") throw new Error("expected hits");
    expect(outcome.retrieved).toHaveLength(1);
  });
});
