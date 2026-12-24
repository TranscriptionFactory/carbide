import { describe, expect, it, vi } from "vitest";
import { GraphService } from "$lib/features/graph/application/graph_service";
import { GraphStore } from "$lib/features/graph/state/graph_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { SearchGraphStore } from "$lib/features/graph/state/search_graph_store.svelte";
import type { GraphPort, SemanticEdge } from "$lib/features/graph/ports";
import type { SearchPort } from "$lib/features/search/ports";
import type { SearchService } from "$lib/features/search";
import type { VaultId } from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";

function make_edge(
  source: string,
  target: string,
  distance: number,
): SemanticEdge {
  return { source, target, distance };
}

function make_mock_graph_port(): GraphPort {
  return {
    load_note_neighborhood: vi.fn().mockResolvedValue({
      center: {},
      backlinks: [],
      outlinks: [],
      orphan_links: [],
      stats: {},
    }),
    load_vault_graph: vi.fn().mockResolvedValue({
      nodes: [],
      edges: [],
      stats: { node_count: 0, edge_count: 0 },
    }),
    invalidate_cache: vi.fn().mockResolvedValue(undefined),
    cache_stats: vi.fn().mockResolvedValue({
      size: 0,
      hits: 0,
      misses: 0,
      insertions: 0,
      evictions: 0,
      hit_rate: 0,
    }),
  };
}

function make_mock_search_port(batch_edges: SemanticEdge[] = []): SearchPort {
  return {
    find_similar_notes: vi.fn().mockResolvedValue([]),
    find_missing_links: vi.fn().mockResolvedValue([]),
    semantic_search_batch: vi.fn().mockResolvedValue(batch_edges),
    search_notes: vi.fn().mockResolvedValue([]),
    suggest_wiki_links: vi.fn().mockResolvedValue([]),
    suggest_planned_links: vi.fn().mockResolvedValue([]),
    get_note_links_snapshot: vi
      .fn()
      .mockResolvedValue({ backlinks: [], outlinks: [], orphan_links: [] }),
    extract_local_note_links: vi
      .fn()
      .mockResolvedValue({ outlink_paths: [], external_links: [] }),
    find_link_sources: vi.fn().mockResolvedValue([]),
    rewrite_note_links: vi
      .fn()
      .mockResolvedValue({ markdown: "", changed: false }),
    resolve_note_link: vi.fn().mockResolvedValue(null),
    resolve_wiki_link: vi.fn().mockResolvedValue(null),
    semantic_search: vi.fn().mockResolvedValue([]),
    hybrid_search: vi.fn().mockResolvedValue({ hits: [], keyword_only: null }),
    search_blocks: vi.fn().mockResolvedValue([]),
    get_embedding_status: vi.fn().mockResolvedValue({
      total_notes: 10,
      embedded_notes: 10,
      eligible_notes: 10,
      embedded_eligible_notes: 10,
      skipped_notes: 0,
      embed_attempt_completed: true,
      embedding_enabled: true,
      model_version: "bge-small-en-v1.5-q",
      is_embedding: false,
    }),
    rebuild_embeddings: vi.fn().mockResolvedValue(undefined),
    get_note_stats: vi.fn().mockResolvedValue({}),
    get_indexed_body: vi.fn().mockResolvedValue(null),
    get_file_cache: vi.fn().mockResolvedValue({}),
    search_headings: vi.fn().mockResolvedValue([]),
    query_sections: vi.fn().mockResolvedValue([]),
    load_smart_link_rules: vi.fn().mockResolvedValue([]),
    save_smart_link_rules: vi.fn().mockResolvedValue(undefined),
    compute_smart_link_suggestions: vi.fn().mockResolvedValue([]),
    compute_smart_link_vault_edges: vi.fn().mockResolvedValue([]),
  };
}

function setup(batch_edges?: SemanticEdge[]) {
  const graph_store = new GraphStore();
  const vault_store = new VaultStore();
  const editor_store = new EditorStore();
  const graph_port = make_mock_graph_port();
  const search_port = make_mock_search_port(batch_edges);

  vault_store.set_vault(create_test_vault({ id: "vault-1" as VaultId }));

  const search_service = {
    run_search_pipeline: vi.fn().mockResolvedValue({ hits: [] }),
  } as unknown as SearchService;

  const service = new GraphService(
    graph_port,
    search_port,
    search_service,
    vault_store,
    editor_store,
    graph_store,
  );

  return { service, graph_store, search_port };
}

describe("GraphService.load_semantic_edges", () => {
  it("does nothing when vault snapshot is null", async () => {
    const { service, graph_store } = setup();
    await service.load_semantic_edges();
    expect(graph_store.semantic_edges).toHaveLength(0);
  });

  it("computes semantic edges regardless of vault size (no cap)", async () => {
    const edges = [make_edge("note-0.md", "note-1.md", 0.2)];
    const { service, graph_store, search_port } = setup(edges);
    const nodes = Array.from({ length: 501 }, (_, i) => ({
      path: `note-${String(i)}.md`,
      title: `Note ${String(i)}`,
    }));
    graph_store.set_vault_snapshot({
      nodes,
      edges: [],
      stats: { node_count: 501, edge_count: 0 },
    });

    await service.load_semantic_edges();
    expect(search_port.semantic_search_batch).toHaveBeenCalled();
    expect(graph_store.semantic_edges).toHaveLength(1);
  });

  it("does nothing when no embeddings exist", async () => {
    const edges = [make_edge("a.md", "b.md", 0.2)];
    const { service, graph_store, search_port } = setup(edges);

    (
      search_port.get_embedding_status as ReturnType<typeof vi.fn>
    ).mockResolvedValue({
      total_notes: 5,
      embedded_notes: 0,
      eligible_notes: 5,
      embedded_eligible_notes: 0,
      skipped_notes: 5,
      embed_attempt_completed: true,
      embedding_enabled: true,
      model_version: "",
      is_embedding: false,
    });

    graph_store.set_vault_snapshot({
      nodes: [
        { path: "a.md", title: "A" },
        { path: "b.md", title: "B" },
      ],
      edges: [],
      stats: { node_count: 2, edge_count: 0 },
    });

    await service.load_semantic_edges();
    expect(search_port.semantic_search_batch).not.toHaveBeenCalled();
    expect(graph_store.semantic_edges).toHaveLength(0);
  });

  it("populates semantic edges from batch KNN results", async () => {
    const edges = [
      make_edge("a.md", "b.md", 0.2),
      make_edge("b.md", "c.md", 0.3),
    ];
    const { service, graph_store } = setup(edges);

    graph_store.set_vault_snapshot({
      nodes: [
        { path: "a.md", title: "A" },
        { path: "b.md", title: "B" },
        { path: "c.md", title: "C" },
      ],
      edges: [],
      stats: { node_count: 3, edge_count: 0 },
    });

    await service.load_semantic_edges();
    expect(graph_store.semantic_edges).toHaveLength(2);
  });

  it("passes correct parameters to batch call", async () => {
    const { service, graph_store, search_port } = setup([]);

    graph_store.set_vault_snapshot({
      nodes: [
        { path: "a.md", title: "A" },
        { path: "b.md", title: "B" },
      ],
      edges: [],
      stats: { node_count: 2, edge_count: 0 },
    });

    await service.load_semantic_edges({
      knn_limit: 5,
      similarity_threshold: 0.8,
    });

    expect(search_port.semantic_search_batch).toHaveBeenCalledWith(
      "vault-1",
      ["a.md", "b.md"],
      5,
      0.19999999999999996, // 1 - 0.8
    );
  });

  it("uses default distance threshold when none specified", async () => {
    const { service, graph_store, search_port } = setup([]);

    graph_store.set_vault_snapshot({
      nodes: [{ path: "a.md", title: "A" }],
      edges: [],
      stats: { node_count: 1, edge_count: 0 },
    });

    await service.load_semantic_edges();

    expect(search_port.semantic_search_batch).toHaveBeenCalledWith(
      "vault-1",
      ["a.md"],
      3,
      0.5,
    );
  });

  it("surfaces a notice and stays off when embeddings are missing", async () => {
    const { service, graph_store, search_port } = setup([]);

    (
      search_port.get_embedding_status as ReturnType<typeof vi.fn>
    ).mockResolvedValue({
      total_notes: 5,
      embedded_notes: 0,
      eligible_notes: 5,
      embedded_eligible_notes: 0,
      skipped_notes: 5,
      embed_attempt_completed: true,
      embedding_enabled: true,
      model_version: "",
      is_embedding: false,
    });

    graph_store.set_vault_snapshot({
      nodes: [{ path: "a.md", title: "A" }],
      edges: [],
      stats: { node_count: 1, edge_count: 0 },
    });
    graph_store.set_show_semantic_edges(true);

    await service.load_semantic_edges();

    expect(search_port.semantic_search_batch).not.toHaveBeenCalled();
    expect(graph_store.show_semantic_edges).toBe(false);
    expect(graph_store.edge_notice).not.toBeNull();
  });
});

describe("GraphService.load_vault_graph inferred edges", () => {
  function setup_load() {
    const graph_store = new GraphStore();
    const vault_store = new VaultStore();
    const editor_store = new EditorStore();
    const graph_port = make_mock_graph_port();
    const search_port = make_mock_search_port([make_edge("a.md", "b.md", 0.2)]);
    vault_store.set_vault(create_test_vault({ id: "vault-1" as VaultId }));
    (graph_port.load_vault_graph as ReturnType<typeof vi.fn>).mockResolvedValue(
      {
        nodes: [
          { path: "a.md", title: "A" },
          { path: "b.md", title: "B" },
        ],
        edges: [],
        stats: { node_count: 2, edge_count: 0 },
      },
    );
    const search_service = {
      run_search_pipeline: vi.fn().mockResolvedValue({ hits: [] }),
    } as unknown as SearchService;
    const service = new GraphService(
      graph_port,
      search_port,
      search_service,
      vault_store,
      editor_store,
      graph_store,
    );
    return { service, graph_store, search_port };
  }

  it("never turns inferred edges on by itself", async () => {
    const { service, graph_store, search_port } = setup_load();
    await service.load_vault_graph();
    expect(graph_store.show_semantic_edges).toBe(false);
    expect(graph_store.show_smart_link_edges).toBe(false);
    expect(search_port.semantic_search_batch).not.toHaveBeenCalled();
    expect(search_port.compute_smart_link_vault_edges).not.toHaveBeenCalled();
  });

  it("reloads semantic edges when the toggle is on and edges are empty", async () => {
    const { service, graph_store, search_port } = setup_load();
    graph_store.set_show_semantic_edges(true);
    await service.load_vault_graph();
    expect(search_port.semantic_search_batch).toHaveBeenCalled();
    expect(graph_store.semantic_edges).toHaveLength(1);
  });

  it("reuses the last explicit semantic settings on reload", async () => {
    const { service, graph_store, search_port } = setup_load();
    graph_store.set_vault_snapshot({
      nodes: [{ path: "a.md", title: "A" }],
      edges: [],
      stats: { node_count: 1, edge_count: 0 },
    });
    await service.load_semantic_edges({
      knn_limit: 7,
      similarity_threshold: 0.9,
    });

    graph_store.set_semantic_edges([]);
    graph_store.set_show_semantic_edges(true);
    await service.load_vault_graph();

    const calls = (
      search_port.semantic_search_batch as ReturnType<typeof vi.fn>
    ).mock.calls;
    const last = calls[calls.length - 1];
    expect(last?.[2]).toBe(7);
    expect(last?.[3]).toBeCloseTo(1 - 0.9);
  });
});

function make_pipeline_hit(path: string, title: string) {
  return { note: { path, title, ctime_ms: 1, mtime_ms: 2 }, score: 1 };
}

function setup_search_graph(
  hits: ReturnType<typeof make_pipeline_hit>[] = [],
  batch_edges: SemanticEdge[] = [],
) {
  const graph_store = new GraphStore();
  const vault_store = new VaultStore();
  const editor_store = new EditorStore();
  const graph_port = make_mock_graph_port();
  const search_port = make_mock_search_port(batch_edges);
  const search_graph_store = new SearchGraphStore();

  vault_store.set_vault(create_test_vault({ id: "vault-1" as VaultId }));

  const search_service = {
    run_search_pipeline: vi.fn().mockResolvedValue({ hits }),
  } as unknown as SearchService;

  const service = new GraphService(
    graph_port,
    search_port,
    search_service,
    vault_store,
    editor_store,
    graph_store,
    search_graph_store,
  );

  const batch_call_count = () =>
    (search_port.semantic_search_batch as ReturnType<typeof vi.fn>).mock.calls
      .length;

  return { service, search_port, search_graph_store, batch_call_count };
}

const TWO_HITS = [
  make_pipeline_hit("a.md", "A"),
  make_pipeline_hit("b.md", "B"),
];

describe("GraphService.execute_search_graph", () => {
  it("skips semantic edge computation while the toggle is off", async () => {
    const { service, search_port, search_graph_store, batch_call_count } =
      setup_search_graph(TWO_HITS, [make_edge("a.md", "b.md", 0.2)]);
    search_graph_store.create_instance("tab-1", "");

    await service.execute_search_graph("tab-1", "foo");

    expect(batch_call_count()).toBe(0);
    const instance = search_graph_store.get_instance("tab-1");
    expect(instance?.semantic_edges).toBeNull();
    expect(instance?.snapshot?.stats.semantic_edge_count).toBe(0);
    expect(instance?.snapshot?.stats.hit_count).toBe(2);
    expect(search_port.semantic_search_batch).not.toHaveBeenCalled();
  });

  it("computes and caches semantic edges while the toggle is on", async () => {
    const { service, search_graph_store, batch_call_count } =
      setup_search_graph(TWO_HITS, [make_edge("a.md", "b.md", 0.2)]);
    search_graph_store.create_instance("tab-1", "");
    search_graph_store.toggle_semantic_edges("tab-1");

    await service.execute_search_graph("tab-1", "foo");

    expect(batch_call_count()).toBe(1);
    const instance = search_graph_store.get_instance("tab-1");
    expect(instance?.semantic_edges).toHaveLength(1);
    expect(instance?.snapshot?.stats.semantic_edge_count).toBe(1);
  });

  // The query embed feeds neighbour ranking (a result-set concern), so it runs
  // regardless of the edge toggle.
  it("embeds the query for neighbour ranking even with the toggle off", async () => {
    const { service, search_port, search_graph_store } =
      setup_search_graph(TWO_HITS);
    search_graph_store.create_instance("tab-1", "");

    await service.execute_search_graph("tab-1", "foo");

    expect(search_port.semantic_search).toHaveBeenCalledWith(
      "vault-1",
      "foo",
      20,
    );
  });

  it("embeds the parsed query text in semantic_search so the cache hits", async () => {
    const { service, search_port, search_graph_store } = setup_search_graph();
    search_graph_store.create_instance("tab-1", "");
    search_graph_store.toggle_semantic_edges("tab-1");

    await service.execute_search_graph("tab-1", "title:foo");

    // hybrid_search (via run_search_pipeline) embeds parse_search_query().text;
    // semantic_search must embed the same stripped text, not the raw query.
    expect(search_port.semantic_search).toHaveBeenCalledWith(
      "vault-1",
      "foo",
      20,
    );
  });

  it("passes plain queries through unchanged", async () => {
    const { service, search_port, search_graph_store } = setup_search_graph();
    search_graph_store.create_instance("tab-2", "");
    search_graph_store.toggle_semantic_edges("tab-2");

    await service.execute_search_graph("tab-2", "react components");

    expect(search_port.semantic_search).toHaveBeenCalledWith(
      "vault-1",
      "react components",
      20,
    );
  });

  it("restricts hits and subgraph nodes to the folder scope", async () => {
    const hits = [
      make_pipeline_hit("Projects/a.md", "A"),
      make_pipeline_hit("Other/b.md", "B"),
    ];
    const graph_port = make_mock_graph_port();
    graph_port.load_vault_graph = vi.fn().mockResolvedValue({
      nodes: [
        { path: "Projects/a.md", title: "A" },
        { path: "Projects/c.md", title: "C" },
        { path: "Other/b.md", title: "B" },
      ],
      edges: [
        { source: "Projects/a.md", target: "Projects/c.md" },
        { source: "Projects/a.md", target: "Other/b.md" },
      ],
      stats: { node_count: 3, edge_count: 2 },
    });
    const list_folder_note_paths = vi
      .fn()
      .mockResolvedValue(new Set(["Projects/a.md", "Projects/c.md"]));

    const graph_store = new GraphStore();
    const vault_store = new VaultStore();
    vault_store.set_vault(create_test_vault({ id: "vault-1" as VaultId }));
    const search_graph_store = new SearchGraphStore();
    const run_search_pipeline = vi.fn().mockResolvedValue({ hits });
    const search_service = {
      run_search_pipeline,
      list_folder_note_paths,
    } as unknown as SearchService;

    const service = new GraphService(
      graph_port,
      make_mock_search_port(),
      search_service,
      vault_store,
      new EditorStore(),
      graph_store,
      search_graph_store,
    );

    search_graph_store.create_instance("tab-1", "");
    search_graph_store.set_folder_scope("tab-1", "Projects");

    await service.execute_search_graph("tab-1", "query");

    expect(list_folder_note_paths).toHaveBeenCalledWith("vault-1", "Projects");
    expect(run_search_pipeline).toHaveBeenCalledWith("vault-1", "query", {
      limit: 50,
      include_linked: true,
      folder_scope: "Projects",
    });
    const snapshot = search_graph_store.get_instance("tab-1")?.snapshot;
    expect(snapshot?.stats.hit_count).toBe(1);
    expect(snapshot?.nodes.map((n) => n.path).sort()).toEqual([
      "Projects/a.md",
      "Projects/c.md",
    ]);
  });
});

describe("GraphService.toggle_search_graph_semantic_edges", () => {
  async function setup_executed_tab() {
    const context = setup_search_graph(TWO_HITS, [
      make_edge("a.md", "b.md", 0.2),
    ]);
    context.search_graph_store.create_instance("tab-1", "");
    await context.service.execute_search_graph("tab-1", "foo");
    return context;
  }

  it("computes edges for the current results on the first toggle on", async () => {
    const { service, search_graph_store, batch_call_count } =
      await setup_executed_tab();
    expect(batch_call_count()).toBe(0);

    await service.toggle_search_graph_semantic_edges("tab-1");

    expect(batch_call_count()).toBe(1);
    const instance = search_graph_store.get_instance("tab-1");
    expect(instance?.show_semantic_edges).toBe(true);
    expect(instance?.semantic_edges).toHaveLength(1);
    expect(instance?.snapshot?.stats.semantic_edge_count).toBe(1);
    expect(
      instance?.snapshot?.edges.filter((e) => e.edge_type === "semantic"),
    ).toEqual([
      { source: "a.md", target: "b.md", edge_type: "semantic", score: 0.2 },
    ]);
  });

  it("does not recompute when toggling off and back on", async () => {
    const { service, search_graph_store, batch_call_count } =
      await setup_executed_tab();

    await service.toggle_search_graph_semantic_edges("tab-1");
    await service.toggle_search_graph_semantic_edges("tab-1");
    await service.toggle_search_graph_semantic_edges("tab-1");

    expect(batch_call_count()).toBe(1);
    const instance = search_graph_store.get_instance("tab-1");
    expect(instance?.show_semantic_edges).toBe(true);
    expect(instance?.snapshot?.stats.semantic_edge_count).toBe(1);
  });

  it("recomputes for the new result set when the search re-executes", async () => {
    const { service, batch_call_count } = await setup_executed_tab();
    await service.toggle_search_graph_semantic_edges("tab-1");
    expect(batch_call_count()).toBe(1);

    await service.execute_search_graph("tab-1", "bar");

    expect(batch_call_count()).toBe(2);
  });

  it("keeps other tabs untouched", async () => {
    const { service, search_graph_store } = await setup_executed_tab();
    search_graph_store.create_instance("tab-2", "");
    await service.execute_search_graph("tab-2", "foo");

    await service.toggle_search_graph_semantic_edges("tab-1");

    const other = search_graph_store.get_instance("tab-2");
    expect(other?.show_semantic_edges).toBe(false);
    expect(other?.semantic_edges).toBeNull();
    expect(other?.snapshot?.stats.semantic_edge_count).toBe(0);
  });

  it("does not hit the port when there are no results yet", async () => {
    const { service, search_graph_store, batch_call_count } =
      setup_search_graph();
    search_graph_store.create_instance("tab-1", "");

    await service.toggle_search_graph_semantic_edges("tab-1");

    expect(batch_call_count()).toBe(0);
    expect(search_graph_store.get_instance("tab-1")?.show_semantic_edges).toBe(
      true,
    );
  });
});

describe("GraphService.toggle_semantic_edges", () => {
  it("toggles show_semantic_edges on", async () => {
    const { service, graph_store } = setup();
    expect(graph_store.show_semantic_edges).toBe(false);
    await service.toggle_semantic_edges();
    expect(graph_store.show_semantic_edges).toBe(true);
  });

  it("triggers load when toggling on and edges are empty", async () => {
    const edges = [make_edge("a.md", "b.md", 0.1)];
    const { service, graph_store, search_port } = setup(edges);

    graph_store.set_vault_snapshot({
      nodes: [
        { path: "a.md", title: "A" },
        { path: "b.md", title: "B" },
      ],
      edges: [],
      stats: { node_count: 2, edge_count: 0 },
    });

    await service.toggle_semantic_edges();
    expect(search_port.semantic_search_batch).toHaveBeenCalled();
    expect(graph_store.semantic_edges).toHaveLength(1);
  });

  it("reloads edges after cache is cleared (simulating settings change)", async () => {
    const edges = [make_edge("a.md", "b.md", 0.1)];
    const { service, graph_store, search_port } = setup(edges);

    graph_store.set_vault_snapshot({
      nodes: [
        { path: "a.md", title: "A" },
        { path: "b.md", title: "B" },
      ],
      edges: [],
      stats: { node_count: 2, edge_count: 0 },
    });

    await service.toggle_semantic_edges();
    expect(graph_store.semantic_edges).toHaveLength(1);

    const call_count = (
      search_port.semantic_search_batch as ReturnType<typeof vi.fn>
    ).mock.calls.length;

    graph_store.set_semantic_edges([]);
    await service.toggle_semantic_edges();
    await service.toggle_semantic_edges();

    expect(
      (search_port.semantic_search_batch as ReturnType<typeof vi.fn>).mock.calls
        .length,
    ).toBeGreaterThan(call_count);
  });

  it("does not reload when toggling off then on with cached edges", async () => {
    const edges = [make_edge("a.md", "b.md", 0.1)];
    const { service, graph_store, search_port } = setup(edges);

    graph_store.set_vault_snapshot({
      nodes: [
        { path: "a.md", title: "A" },
        { path: "b.md", title: "B" },
      ],
      edges: [],
      stats: { node_count: 2, edge_count: 0 },
    });

    await service.toggle_semantic_edges();
    const call_count = (
      search_port.semantic_search_batch as ReturnType<typeof vi.fn>
    ).mock.calls.length;

    await service.toggle_semantic_edges();
    await service.toggle_semantic_edges();

    expect(
      (search_port.semantic_search_batch as ReturnType<typeof vi.fn>).mock.calls
        .length,
    ).toBe(call_count);
  });
});

describe("GraphService.expand_search_graph_node linked sources", () => {
  function setup_expand() {
    const graph_store = new GraphStore();
    const vault_store = new VaultStore();
    const editor_store = new EditorStore();
    const graph_port = make_mock_graph_port();
    const search_port = make_mock_search_port();
    const search_graph_store = new SearchGraphStore();
    vault_store.set_vault(create_test_vault({ id: "vault-1" as VaultId }));
    search_graph_store.create_instance("tab-1", "query");
    search_graph_store.set_snapshot(
      "tab-1",
      {
        query: "query",
        nodes: [],
        edges: [],
        stats: {
          hit_count: 0,
          neighbor_count: 0,
          wiki_edge_count: 0,
          semantic_edge_count: 0,
          smart_link_edge_count: 0,
        },
      },
      new Set<string>(),
      null,
    );
    const search_service = {
      run_search_pipeline: vi.fn().mockResolvedValue({ hits: [] }),
    } as unknown as SearchService;
    const service = new GraphService(
      graph_port,
      search_port,
      search_service,
      vault_store,
      editor_store,
      graph_store,
      search_graph_store,
    );
    return { service, search_port };
  }

  it("keeps the already-linked filter on and includes sources by default", async () => {
    const { service, search_port } = setup_expand();

    await service.expand_search_graph_node("tab-1", "a.md");

    expect(search_port.find_similar_notes).toHaveBeenCalledWith(
      "vault-1",
      "a.md",
      5,
      true,
      true,
    );
  });

  it("excludes linked sources when the setting is off", async () => {
    const { service, search_port } = setup_expand();

    await service.expand_search_graph_node("tab-1", "a.md", false);

    expect(search_port.find_similar_notes).toHaveBeenCalledWith(
      "vault-1",
      "a.md",
      5,
      true,
      false,
    );
  });
});
