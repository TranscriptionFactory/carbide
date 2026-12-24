import { describe, expect, it, vi } from "vitest";
import { solve_query } from "$lib/features/query/domain/query_solver";
import type { QueryBackends } from "$lib/features/query/domain/query_solver";
import type { ParsedQuery, QueryClause } from "$lib/features/query/types";
import type { VaultId } from "$lib/shared/types/ids";

function make_backends(overrides?: Partial<QueryBackends>): QueryBackends {
  return {
    search: {
      search_notes: vi.fn().mockResolvedValue([]),
      get_note_links_snapshot: vi
        .fn()
        .mockResolvedValue({ backlinks: [], outlinks: [], orphan_links: [] }),
    } as never,
    index: {
      list_note_paths_by_prefix: vi.fn().mockResolvedValue([]),
    } as never,
    tags: {
      get_notes_for_tag_prefix: vi.fn().mockResolvedValue([]),
      list_all_tags: vi.fn().mockResolvedValue([]),
      get_notes_for_tag: vi.fn().mockResolvedValue([]),
    } as never,
    bases: {
      query: vi.fn().mockResolvedValue({ rows: [], total: 0 }),
    } as never,
    ...overrides,
  };
}

const VAULT_ID = "test-vault" as VaultId;

describe("query_solver", () => {
  it("returns empty results for empty clause group", async () => {
    const query: ParsedQuery = {
      form: "notes",
      root: { kind: "group", join: "and", clauses: [] },
    };
    const result = await solve_query(VAULT_ID, query, make_backends());
    expect(result.items).toEqual([]);
    expect(result.total).toBe(0);
  });

  it("dispatches with tag to tags port", async () => {
    const tags = {
      get_notes_for_tag_prefix: vi
        .fn()
        .mockResolvedValue(["notes/a.md", "notes/b.md"]),
    };
    const query: ParsedQuery = {
      form: "notes",
      root: {
        kind: "clause",
        type: "with",
        negated: false,
        value: { kind: "tag", tag: "project" },
      },
    };
    const result = await solve_query(
      VAULT_ID,
      query,
      make_backends({ tags: tags as never }),
    );
    expect(tags.get_notes_for_tag_prefix).toHaveBeenCalledWith(
      VAULT_ID,
      "project",
    );
    expect(result.items).toHaveLength(2);
    expect(result.items[0]!.note.path).toBe("notes/a.md");
  });

  it("dispatches with text to search port", async () => {
    const search = {
      search_notes: vi.fn().mockResolvedValue([
        {
          note: {
            id: "a.md",
            path: "a.md",
            name: "a.md",
            title: "a",
            mtime_ms: 0,
            ctime_ms: 0,
            size_bytes: 0,
            file_type: null,
          },
          score: 1,
        },
      ]),
      get_note_links_snapshot: vi.fn(),
    };
    const query: ParsedQuery = {
      form: "notes",
      root: {
        kind: "clause",
        type: "with",
        negated: false,
        value: { kind: "text", value: "hello" },
      },
    };
    const result = await solve_query(
      VAULT_ID,
      query,
      make_backends({ search: search as never }),
    );
    expect(search.search_notes).toHaveBeenCalled();
    expect(result.items).toHaveLength(1);
  });

  it("dispatches in clause to index port", async () => {
    const index = {
      list_note_paths_by_prefix: vi
        .fn()
        .mockResolvedValue(["Projects/a.md", "Projects/b.md"]),
    };
    const query: ParsedQuery = {
      form: "notes",
      root: {
        kind: "clause",
        type: "in",
        negated: false,
        value: { kind: "wikilink", target: "Projects" },
      },
    };
    const result = await solve_query(
      VAULT_ID,
      query,
      make_backends({ index: index as never }),
    );
    expect(index.list_note_paths_by_prefix).toHaveBeenCalledWith(
      VAULT_ID,
      "Projects/",
    );
    expect(result.items).toHaveLength(2);
  });

  it("dispatches linked_from to search port backlinks", async () => {
    const search = {
      search_notes: vi.fn(),
      get_note_links_snapshot: vi.fn().mockResolvedValue({
        backlinks: [],
        outlinks: [
          {
            id: "target.md",
            path: "target.md",
            name: "target.md",
            title: "target",
            mtime_ms: 0,
            ctime_ms: 0,
            size_bytes: 0,
            file_type: null,
          },
        ],
        orphan_links: [],
      }),
    };
    const query: ParsedQuery = {
      form: "notes",
      root: {
        kind: "clause",
        type: "linked_from",
        negated: false,
        value: { kind: "wikilink", target: "Index" },
      },
    };
    const result = await solve_query(
      VAULT_ID,
      query,
      make_backends({ search: search as never }),
    );
    expect(search.get_note_links_snapshot).toHaveBeenCalledWith(
      VAULT_ID,
      "Index.md",
    );
    expect(result.items).toHaveLength(1);
  });

  it("composes AND clauses by intersection", async () => {
    const tags = {
      get_notes_for_tag_prefix: vi
        .fn()
        .mockResolvedValue(["a.md", "b.md", "c.md"]),
    };
    const index = {
      list_note_paths_by_prefix: vi.fn().mockResolvedValue(["b.md", "c.md"]),
    };
    const query: ParsedQuery = {
      form: "notes",
      root: {
        kind: "group",
        join: "and",
        clauses: [
          {
            kind: "clause",
            type: "with",
            negated: false,
            value: { kind: "tag", tag: "project" },
          },
          {
            kind: "clause",
            type: "in",
            negated: false,
            value: { kind: "wikilink", target: "Archive" },
          },
        ],
      },
    };
    const result = await solve_query(
      VAULT_ID,
      query,
      make_backends({ tags: tags as never, index: index as never }),
    );
    expect(result.items).toHaveLength(2);
    expect(result.items.map((i) => i.note.path)).toEqual(["b.md", "c.md"]);
  });

  it("composes OR clauses by union", async () => {
    const tags = {
      get_notes_for_tag_prefix: vi.fn().mockResolvedValue(["a.md"]),
    };
    const index = {
      list_note_paths_by_prefix: vi.fn().mockResolvedValue(["b.md"]),
    };
    const query: ParsedQuery = {
      form: "notes",
      root: {
        kind: "group",
        join: "or",
        clauses: [
          {
            kind: "clause",
            type: "with",
            negated: false,
            value: { kind: "tag", tag: "project" },
          },
          {
            kind: "clause",
            type: "in",
            negated: false,
            value: { kind: "wikilink", target: "Archive" },
          },
        ],
      },
    };
    const result = await solve_query(
      VAULT_ID,
      query,
      make_backends({ tags: tags as never, index: index as never }),
    );
    expect(result.items).toHaveLength(2);
  });

  it("tracks elapsed_ms", async () => {
    const query: ParsedQuery = {
      form: "notes",
      root: {
        kind: "clause",
        type: "with",
        negated: false,
        value: { kind: "tag", tag: "test" },
      },
    };
    const result = await solve_query(VAULT_ID, query, make_backends());
    expect(result.elapsed_ms).toBeGreaterThanOrEqual(0);
  });

  it("translates symbolic property operators to bases operators", async () => {
    const bases = { query: vi.fn().mockResolvedValue({ rows: [], total: 0 }) };
    const cases: Array<[string, string]> = [
      ["=", "eq"],
      ["!=", "neq"],
      [">", "gt"],
      ["<", "lt"],
      [">=", "gte"],
      ["<=", "lte"],
      ["contains", "contains"],
    ];
    for (const [symbolic, expected] of cases) {
      const query: ParsedQuery = {
        form: "notes",
        root: {
          kind: "clause",
          type: "with_property",
          negated: false,
          value: { kind: "text", value: "now()-1d" },
          property_name: "created",
          property_operator: symbolic,
        },
      };
      await solve_query(
        VAULT_ID,
        query,
        make_backends({ bases: bases as never }),
      );
      expect(bases.query).toHaveBeenLastCalledWith(VAULT_ID, {
        filters: [
          { property: "created", operator: expected, value: "now()-1d" },
        ],
        sort: [],
        limit: 200,
        offset: 0,
      });
    }
  });

  describe("a property with more notes than one page", () => {
    const paths = [
      ...Array.from({ length: 450 }, (_, i) => `Other/n${String(i)}.md`),
      "Work/one.md",
    ];

    function paged_bases() {
      return {
        query: vi.fn(
          (_vault: string, query: { limit: number; offset: number }) =>
            Promise.resolve({
              rows: paths
                .slice(query.offset, query.offset + query.limit)
                .map((path) => ({ note: { id: path, path } })),
              total: paths.length,
            }),
        ),
      };
    }

    const property: QueryClause = {
      kind: "clause",
      type: "with_property",
      negated: false,
      value: { kind: "text", value: "open" },
      property_name: "status",
      property_operator: "=",
    };

    it("returns each note one time", async () => {
      const bases = paged_bases();
      const result = await solve_query(
        VAULT_ID,
        { form: "notes", root: property },
        make_backends({ bases: bases as never }),
      );
      expect(result.items.map((item) => item.note.path)).toEqual(paths);
      expect(bases.query).toHaveBeenCalledTimes(3);
    });

    it("finds the notes of a folder that come after the first page", async () => {
      const result = await solve_query(
        VAULT_ID,
        {
          form: "notes",
          root: {
            kind: "group",
            join: "and",
            clauses: [
              property,
              {
                kind: "clause",
                type: "in",
                negated: false,
                value: { kind: "text", value: "Work" },
              },
            ],
          },
        },
        make_backends({
          bases: paged_bases() as never,
          index: {
            list_note_paths_by_prefix: vi
              .fn()
              .mockResolvedValue(["Work/one.md"]),
          } as never,
        }),
      );
      expect(result.items.map((item) => item.note.path)).toEqual([
        "Work/one.md",
      ]);
    });

    it("returns each note one time when the index gets a note between two pages", async () => {
      const bases = paged_bases();
      const all = [...paths];
      bases.query.mockImplementationOnce(async (vault, query) => {
        const first_page = await paged_bases().query(vault, query);
        paths.unshift("Early/new.md");
        return first_page;
      });
      const result = await solve_query(
        VAULT_ID,
        { form: "notes", root: property },
        make_backends({ bases: bases as never }),
      ).finally(() => paths.shift());
      expect(result.items.map((item) => item.note.path)).toEqual(all);
    });

    it("stops when the backend has fewer rows than its total", async () => {
      const bases = {
        query: vi.fn().mockResolvedValue({ rows: [], total: 5 }),
      };
      const result = await solve_query(
        VAULT_ID,
        { form: "notes", root: property },
        make_backends({ bases: bases as never }),
      );
      expect(result.items).toEqual([]);
      expect(bases.query).toHaveBeenCalledTimes(1);
    });
  });

  describe("sections form", () => {
    function note_meta(path: string) {
      return {
        id: path,
        path,
        name: "note.md",
        title: "Note",
        blurb: "",
        mtime_ms: 0,
        ctime_ms: 0,
        size_bytes: 0,
        file_type: null,
      };
    }

    function section_hit(
      path: string,
      heading_path: string,
      start_line: number,
    ) {
      const segments = heading_path.split("/");
      return {
        note: note_meta(path),
        heading_id: `h-${String(start_line)}`,
        title: segments[segments.length - 1] ?? heading_path,
        level: segments.length,
        heading_path,
        start_line,
        end_line: start_line + 2,
        word_count: 5,
      };
    }

    it("maps named to a title filter and returns section rows", async () => {
      const search = {
        query_sections: vi
          .fn()
          .mockResolvedValue([section_hit("notes/a.md", "Meeting/Q4", 4)]),
      };
      const query: ParsedQuery = {
        form: "sections",
        root: {
          kind: "clause",
          type: "named",
          negated: false,
          value: { kind: "text", value: "Q4" },
        },
      };

      const result = await solve_query(
        VAULT_ID,
        query,
        make_backends({ search: search as never }),
      );

      expect(search.query_sections).toHaveBeenCalledWith(VAULT_ID, {
        limit: 200,
        title: "Q4",
      });
      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.section).toEqual({
        heading_id: "h-4",
        title: "Q4",
        level: 2,
        heading_path: "Meeting/Q4",
        start_line: 4,
        end_line: 6,
        word_count: 5,
      });
      expect(result.items[0]?.matched_clauses).toEqual(['named:"Q4"']);
    });

    it("maps a regex named value to a regex title filter", async () => {
      const search = { query_sections: vi.fn().mockResolvedValue([]) };
      const query: ParsedQuery = {
        form: "sections",
        root: {
          kind: "clause",
          type: "named",
          negated: false,
          value: { kind: "regex", pattern: "Meet.ng", flags: "i" },
        },
      };

      await solve_query(
        VAULT_ID,
        query,
        make_backends({ search: search as never }),
      );

      expect(search.query_sections).toHaveBeenCalledWith(VAULT_ID, {
        limit: 200,
        title: "Meet.ng",
        title_is_regex: true,
      });
    });

    it("maps in to a folder path prefix", async () => {
      const search = { query_sections: vi.fn().mockResolvedValue([]) };
      const query: ParsedQuery = {
        form: "sections",
        root: {
          kind: "clause",
          type: "in",
          negated: false,
          value: { kind: "text", value: "Projects" },
        },
      };

      await solve_query(
        VAULT_ID,
        query,
        make_backends({ search: search as never }),
      );

      expect(search.query_sections).toHaveBeenCalledWith(VAULT_ID, {
        limit: 200,
        path_prefix: "Projects/",
      });
    });

    it("maps under to a heading path filter", async () => {
      const search = { query_sections: vi.fn().mockResolvedValue([]) };
      const query: ParsedQuery = {
        form: "sections",
        root: {
          kind: "clause",
          type: "under",
          negated: false,
          value: { kind: "text", value: "Roadmap/Q4" },
        },
      };

      await solve_query(
        VAULT_ID,
        query,
        make_backends({ search: search as never }),
      );

      expect(search.query_sections).toHaveBeenCalledWith(VAULT_ID, {
        limit: 200,
        heading_path_under: "Roadmap/Q4",
      });
    });

    it("keeps a section row when a note-level clause matches its note", async () => {
      const search = {
        query_sections: vi
          .fn()
          .mockResolvedValue([
            section_hit("notes/a.md", "Meeting", 0),
            section_hit("notes/b.md", "Meeting", 0),
          ]),
      };
      const bases = {
        query: vi.fn().mockResolvedValue({
          rows: [{ note: note_meta("notes/a.md") }],
          total: 1,
        }),
      };
      const query: ParsedQuery = {
        form: "sections",
        root: {
          kind: "group",
          join: "and",
          clauses: [
            {
              kind: "clause",
              type: "named",
              negated: false,
              value: { kind: "text", value: "Meeting" },
            },
            {
              kind: "clause",
              type: "with_property",
              negated: false,
              value: { kind: "text", value: "Smith" },
              property_name: "author",
              property_operator: "=",
            },
          ],
        },
      };

      const result = await solve_query(
        VAULT_ID,
        query,
        make_backends({ search: search as never, bases: bases as never }),
      );

      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.note.path).toBe("notes/a.md");
      expect(result.items[0]?.section?.heading_path).toBe("Meeting");
    });

    it("keeps two same-path sections of one note apart through an OR", async () => {
      const first = {
        ...section_hit("notes/a.md", "A/Notes", 2),
        heading_id: "notes",
      };
      const second = {
        ...section_hit("notes/a.md", "A/Notes", 8),
        heading_id: "notes-1",
      };
      const search = {
        query_sections: vi.fn(
          (_vault: unknown, filter: { path_prefix?: string }) =>
            Promise.resolve(filter.path_prefix ? [first] : [second]),
        ),
      };
      const query: ParsedQuery = {
        form: "sections",
        root: {
          kind: "group",
          join: "or",
          clauses: [
            {
              kind: "clause",
              type: "in",
              negated: false,
              value: { kind: "text", value: "notes" },
            },
            {
              kind: "clause",
              type: "named",
              negated: false,
              value: { kind: "text", value: "Notes" },
            },
          ],
        },
      };

      const result = await solve_query(
        VAULT_ID,
        query,
        make_backends({ search: search as never }),
      );

      const ids = result.items.map((item) => item.section?.heading_id);
      expect(ids).toEqual(["notes", "notes-1"]);
    });

    it("issues one call carrying every section clause of an AND", async () => {
      const search = {
        query_sections: vi
          .fn()
          .mockResolvedValue([section_hit("Projects/a.md", "Meeting", 0)]),
      };
      const query: ParsedQuery = {
        form: "sections",
        root: {
          kind: "group",
          join: "and",
          clauses: [
            {
              kind: "clause",
              type: "named",
              negated: false,
              value: { kind: "text", value: "Meeting" },
            },
            {
              kind: "clause",
              type: "in",
              negated: false,
              value: { kind: "text", value: "Projects" },
            },
          ],
        },
      };

      const result = await solve_query(
        VAULT_ID,
        query,
        make_backends({ search: search as never }),
      );

      expect(search.query_sections).toHaveBeenCalledTimes(1);
      expect(search.query_sections).toHaveBeenCalledWith(VAULT_ID, {
        limit: 200,
        title: "Meeting",
        path_prefix: "Projects/",
      });
      expect(result.items).toHaveLength(1);
      expect(result.items[0]?.matched_clauses).toEqual([
        'named:"Meeting"',
        "in:Projects",
      ]);
    });

    function tagged_section_backends() {
      const rows = [
        section_hit("notes/a.md", "Decision", 0),
        section_hit("notes/b.md", "Decision", 0),
        section_hit("notes/a.md", "Other", 4),
      ];
      const search = {
        query_sections: vi.fn(
          (_vault: unknown, filter: { title?: string; paths?: string[] }) =>
            Promise.resolve(
              rows.filter(
                (row) =>
                  (!filter.title || row.title === filter.title) &&
                  (!filter.paths || filter.paths.includes(row.note.path)),
              ),
            ),
        ),
      };
      const tags = {
        get_notes_for_tag_prefix: vi.fn().mockResolvedValue(["notes/a.md"]),
      };
      return {
        search,
        backends: make_backends({
          search: search as never,
          tags: tags as never,
        }),
      };
    }

    const with_project = {
      kind: "clause",
      type: "with",
      negated: false,
      value: { kind: "tag", tag: "project" },
    } as const;
    const named_decision = {
      kind: "clause",
      type: "named",
      negated: false,
      value: { kind: "text", value: "Decision" },
    } as const;

    it("restricts the section call to the notes a with clause matched, whichever side it is on", async () => {
      const first = tagged_section_backends();
      const with_first = await solve_query(
        VAULT_ID,
        {
          form: "sections",
          root: {
            kind: "group",
            join: "and",
            clauses: [with_project, named_decision],
          },
        },
        first.backends,
      );
      const second = tagged_section_backends();
      const with_last = await solve_query(
        VAULT_ID,
        {
          form: "sections",
          root: {
            kind: "group",
            join: "and",
            clauses: [named_decision, with_project],
          },
        },
        second.backends,
      );

      expect(first.search.query_sections).toHaveBeenCalledWith(VAULT_ID, {
        limit: 200,
        title: "Decision",
        paths: ["notes/a.md"],
      });
      expect(with_first.items.map((item) => item.section?.heading_id)).toEqual([
        "h-0",
      ]);
      expect(with_first.items[0]?.note.path).toBe("notes/a.md");
      expect(with_last.items).toEqual(with_first.items);
      expect(with_first.items[0]?.matched_clauses).toEqual([
        'named:"Decision"',
        "with:#project",
      ]);
    });

    it("returns section rows for a lone with clause", async () => {
      const { search, backends } = tagged_section_backends();
      const result = await solve_query(
        VAULT_ID,
        { form: "sections", root: with_project },
        backends,
      );

      expect(search.query_sections).toHaveBeenCalledWith(VAULT_ID, {
        limit: 200,
        paths: ["notes/a.md"],
      });
      expect(result.items.map((item) => item.section?.heading_path)).toEqual([
        "Decision",
        "Other",
      ]);
      expect(
        result.items.every((item) => item.note.path === "notes/a.md"),
      ).toBe(true);
      expect(result.items[0]?.matched_clauses).toEqual(["with:#project"]);
    });

    it("skips the section call when the note-level clauses agree on no note", async () => {
      const search = { query_sections: vi.fn().mockResolvedValue([]) };
      const bases = {
        query: vi.fn().mockResolvedValue({ rows: [], total: 0 }),
      };
      const result = await solve_query(
        VAULT_ID,
        {
          form: "sections",
          root: {
            kind: "group",
            join: "and",
            clauses: [
              named_decision,
              {
                kind: "clause",
                type: "with_property",
                negated: false,
                value: { kind: "text", value: "Smith" },
                property_name: "author",
                property_operator: "=",
              },
            ],
          },
        },
        make_backends({ search: search as never, bases: bases as never }),
      );

      expect(search.query_sections).not.toHaveBeenCalled();
      expect(result.items).toEqual([]);
    });

    it("keeps two sections of one note apart through an OR", async () => {
      const search = {
        query_sections: vi.fn(
          (
            _vault: unknown,
            filter: { path_prefix?: string; heading_path_under?: string },
          ) =>
            Promise.resolve(
              filter.path_prefix
                ? [section_hit("notes/a.md", "Meeting", 0)]
                : [section_hit("notes/a.md", "Meeting/Q4", 4)],
            ),
        ),
      };
      const query: ParsedQuery = {
        form: "sections",
        root: {
          kind: "group",
          join: "or",
          clauses: [
            {
              kind: "clause",
              type: "in",
              negated: false,
              value: { kind: "text", value: "Projects" },
            },
            {
              kind: "clause",
              type: "under",
              negated: false,
              value: { kind: "text", value: "Meeting/Q4" },
            },
          ],
        },
      };

      const result = await solve_query(
        VAULT_ID,
        query,
        make_backends({ search: search as never }),
      );

      const headings = result.items.map((item) => item.section?.heading_path);
      expect(headings).toEqual(["Meeting", "Meeting/Q4"]);
    });
  });
});
