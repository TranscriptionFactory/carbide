import type { EditorStore } from "$lib/features/editor";
import type { GraphPort, SemanticEdge } from "$lib/features/graph/ports";
import type { SearchGraphStore } from "$lib/features/graph/state/search_graph_store.svelte";
import type { GraphStore } from "$lib/features/graph/state/graph_store.svelte";
import {
  SEMANTIC_EDGE_DISTANCE_THRESHOLD,
  SEMANTIC_EDGE_KNN_LIMIT,
} from "$lib/features/graph/domain/semantic_edges";
import {
  SMART_LINK_EDGE_MIN_SCORE,
  SMART_LINK_EDGE_PER_NOTE_LIMIT,
} from "$lib/features/graph/domain/smart_link_edges";
import type { SearchPort } from "$lib/features/search";
import type { SearchService } from "$lib/features/search";
import { parse_search_query } from "$lib/features/search";
import {
  extract_search_subgraph,
  apply_semantic_edges_to_snapshot,
  apply_smart_link_edges_to_snapshot,
  compute_auto_expanded_ids,
  merge_expansion_into_snapshot,
  type SearchSubgraphHit,
} from "$lib/features/graph/domain/search_subgraph";
import type { VaultStore } from "$lib/features/vault";
import type { VaultId } from "$lib/shared/types/ids";
import { error_message } from "$lib/shared/utils/error_message";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("graph_service");

export class GraphService {
  private neighborhood_load_revision = 0;
  private vault_load_revision = 0;
  private semantic_load_revision = 0;
  private smart_link_load_revision = 0;
  private hierarchy_load_revision = 0;
  private search_graph_revisions = new Map<string, number>();
  private semantic_edge_settings?: {
    knn_limit?: number;
    similarity_threshold?: number;
  };

  constructor(
    private readonly graph_port: GraphPort,
    private readonly search_port: SearchPort,
    private readonly search_service: SearchService,
    private readonly vault_store: VaultStore,
    private readonly editor_store: EditorStore,
    private readonly graph_store: GraphStore,
    private readonly search_graph_store?: SearchGraphStore,
  ) {}

  private get_active_vault_id() {
    return this.vault_store.vault?.id ?? null;
  }

  async load_note_neighborhood(note_path: string): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      this.graph_store.clear();
      return;
    }

    const revision = ++this.neighborhood_load_revision;
    this.graph_store.set_panel_open(true);
    this.graph_store.start_loading(note_path);

    try {
      const snapshot = await this.graph_port.load_note_neighborhood(
        vault_id,
        note_path,
      );
      if (revision !== this.neighborhood_load_revision) return;
      this.graph_store.set_snapshot(snapshot);
    } catch (error) {
      if (revision !== this.neighborhood_load_revision) return;
      const message = error_message(error);
      log.error("Load graph neighborhood failed", {
        error: message,
        note_path,
      });
      this.graph_store.set_error(note_path, message);
    }
  }

  async focus_active_note(): Promise<void> {
    this.graph_store.set_panel_open(true);
    this.graph_store.set_view_mode("neighborhood");

    const note_path = this.editor_store.open_note?.meta.path ?? null;
    if (!note_path) {
      this.graph_store.clear_snapshot();
      return;
    }

    await this.load_note_neighborhood(note_path);
  }

  async invalidate_cache(note_id?: string): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    await this.graph_port.invalidate_cache(vault_id, note_id);
  }

  async load_vault_graph(): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      this.graph_store.clear();
      return;
    }

    const revision = ++this.vault_load_revision;
    this.graph_store.start_loading_vault();

    log.info("Starting vault graph load", { vault_id });

    try {
      const timeout_ms = 15_000;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const snapshot = await Promise.race([
        this.graph_port.load_vault_graph(vault_id),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(
                `Vault graph load timed out after ${String(timeout_ms)}ms`,
              ),
            );
          }, timeout_ms);
        }),
      ]).finally(() => clearTimeout(timer));
      if (revision !== this.vault_load_revision) return;
      log.info("Vault graph loaded", {
        nodes: snapshot.stats.node_count,
        edges: snapshot.stats.edge_count,
      });
      this.graph_store.set_vault_snapshot(snapshot);
      await this.reload_visible_vault_edges();
    } catch (error) {
      if (revision !== this.vault_load_revision) return;
      const message = error_message(error);
      log.error("Load vault graph failed", { error: message });
      this.graph_store.set_error("vault", message);
    }
  }

  // Edges are only computed when the user has toggled them on; a fresh load
  // never turns them on by itself (the batch KNN is too costly for startup).
  private async reload_visible_vault_edges(): Promise<void> {
    if (
      this.graph_store.show_semantic_edges &&
      this.graph_store.semantic_edges.length === 0
    ) {
      await this.load_semantic_edges();
    }
    if (
      this.graph_store.show_smart_link_edges &&
      this.graph_store.smart_link_edges.length === 0
    ) {
      await this.load_smart_link_edges();
    }
  }

  async load_hierarchy(_root_key: string | null = null): Promise<void> {
    this.graph_store.set_error("hierarchy", "Hierarchy view unavailable");
  }

  async toggle_view_mode(): Promise<void> {
    if (this.graph_store.view_mode === "neighborhood") {
      this.graph_store.set_view_mode("vault");
      await this.load_vault_graph();
    } else {
      this.graph_store.set_view_mode("neighborhood");
      await this.focus_active_note();
    }
  }

  async refresh_current(): Promise<void> {
    if (this.graph_store.view_mode === "vault") {
      const vault_id = this.get_active_vault_id();
      if (!vault_id) return;
      await this.invalidate_cache();
      await this.load_vault_graph();
      return;
    }

    if (this.graph_store.view_mode === "hierarchy") {
      await this.load_hierarchy(this.graph_store.hierarchy_root_key);
      return;
    }

    const note_path = this.graph_store.center_note_path;
    if (!note_path) {
      return;
    }

    await this.invalidate_cache(note_path);
    await this.load_note_neighborhood(note_path);
  }

  close_panel(): void {
    this.graph_store.set_panel_open(false);
    this.graph_store.clear_interaction_state();
  }

  clear(): void {
    ++this.neighborhood_load_revision;
    ++this.vault_load_revision;
    ++this.semantic_load_revision;
    ++this.smart_link_load_revision;
    ++this.hierarchy_load_revision;
    this.graph_store.clear();
  }

  set_filter_query(query: string): void {
    this.graph_store.set_filter_query(query);
  }

  select_node(node_id: string | null): void {
    this.graph_store.select_node(node_id);
  }

  set_hovered_node(node_id: string | null): void {
    this.graph_store.set_hovered_node(node_id);
  }

  // `similarity_threshold` is a cosine, not a distance: the backend filter is
  // on distance, so it is inverted here and nowhere else.
  async load_semantic_edges(settings?: {
    knn_limit?: number;
    similarity_threshold?: number;
  }): Promise<void> {
    const vault_id = this.get_active_vault_id();
    const snapshot = this.graph_store.vault_snapshot;
    if (!vault_id || !snapshot) return;

    if (settings) this.semantic_edge_settings = settings;
    const effective = settings ?? this.semantic_edge_settings;
    const knn_limit = effective?.knn_limit ?? SEMANTIC_EDGE_KNN_LIMIT;
    const threshold = effective?.similarity_threshold;

    try {
      const status = await this.search_port.get_embedding_status(vault_id);
      if (status.embedded_notes === 0) {
        log.warn("No embeddings found — semantic edges unavailable", {
          total_notes: status.total_notes,
          model_version: status.model_version,
        });
        this.graph_store.set_show_semantic_edges(false);
        this.graph_store.set_edge_notice(
          "Semantic connections need embeddings — build the index in Settings → Links & Search.",
        );
        return;
      }
      log.info("Loading semantic edges", {
        embedded: status.embedded_notes,
        total: status.total_notes,
        nodes: snapshot.stats.node_count,
        knn_limit,
        similarity_threshold: threshold,
      });
    } catch {
      log.warn("Could not check embedding status, proceeding anyway");
    }

    const revision = ++this.semantic_load_revision;
    const distance_cutoff =
      threshold !== undefined
        ? 1 - threshold
        : SEMANTIC_EDGE_DISTANCE_THRESHOLD;
    const paths = snapshot.nodes.map((n) => n.path);

    try {
      const edges = await this.search_port.semantic_search_batch(
        vault_id,
        paths,
        knn_limit,
        distance_cutoff,
      );
      if (revision !== this.semantic_load_revision) return;

      log.info("Semantic edges loaded", {
        notes_queried: paths.length,
        edges_built: edges.length,
        distance_cutoff,
      });

      this.graph_store.set_semantic_edges(edges);
      this.graph_store.set_edge_notice(null);
    } catch (error) {
      if (revision !== this.semantic_load_revision) return;
      log.error("Failed to load semantic edges", {
        error: error_message(error),
      });
    }
  }

  async toggle_semantic_edges(settings?: {
    knn_limit?: number;
    similarity_threshold?: number;
  }): Promise<void> {
    this.graph_store.toggle_show_semantic_edges();
    if (
      this.graph_store.show_semantic_edges &&
      this.graph_store.semantic_edges.length === 0
    ) {
      await this.load_semantic_edges(settings);
    }
  }

  async load_smart_link_edges(settings?: {
    min_score?: number;
    per_note_limit?: number;
  }): Promise<void> {
    const vault_id = this.get_active_vault_id();
    const snapshot = this.graph_store.vault_snapshot;
    if (!vault_id || !snapshot) return;

    const revision = ++this.smart_link_load_revision;
    const min_score = settings?.min_score ?? SMART_LINK_EDGE_MIN_SCORE;
    const per_note_limit =
      settings?.per_note_limit ?? SMART_LINK_EDGE_PER_NOTE_LIMIT;

    try {
      const raw_edges = await this.search_port.compute_smart_link_vault_edges(
        vault_id,
        min_score,
        per_note_limit,
      );
      if (revision !== this.smart_link_load_revision) return;

      const edges = raw_edges.map((e) => ({
        source: e.sourcePath,
        target: e.targetPath,
        score: e.score,
        rules: e.rules.map((r) => ({
          rule_id: r.ruleId,
          raw_score: r.rawScore,
        })),
      }));

      log.info("Smart link edges loaded", {
        edges_count: edges.length,
        min_score,
        per_note_limit,
      });

      this.graph_store.set_smart_link_edges(edges);
    } catch (error) {
      if (revision !== this.smart_link_load_revision) return;
      log.error("Failed to load smart link edges", {
        error: error_message(error),
      });
    }
  }

  async toggle_smart_link_edges(settings?: {
    min_score?: number;
    per_note_limit?: number;
  }): Promise<void> {
    this.graph_store.toggle_show_smart_link_edges();
    if (
      this.graph_store.show_smart_link_edges &&
      this.graph_store.smart_link_edges.length === 0
    ) {
      await this.load_smart_link_edges(settings);
    }
  }

  private next_search_graph_revision(tab_id: string): number {
    const revision = (this.search_graph_revisions.get(tab_id) ?? 0) + 1;
    this.search_graph_revisions.set(tab_id, revision);
    return revision;
  }

  private is_current_search_graph(tab_id: string, revision: number): boolean {
    return (this.search_graph_revisions.get(tab_id) ?? 0) === revision;
  }

  async execute_search_graph(
    tab_id: string,
    query: string,
    similarity_threshold?: number,
    include_linked_sources = true,
  ): Promise<void> {
    if (!this.search_graph_store) return;
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;

    const revision = this.next_search_graph_revision(tab_id);
    const is_current = () => this.is_current_search_graph(tab_id, revision);
    this.search_graph_store.set_loading(tab_id);
    this.search_graph_store.update_query(tab_id, query);

    try {
      const folder_scope =
        this.search_graph_store.get_instance(tab_id)?.folder_scope ?? null;
      const { hits: pipeline_hits } =
        await this.search_service.run_search_pipeline(vault_id, query, {
          limit: 50,
          include_linked: include_linked_sources,
          folder_scope,
        });
      if (!is_current()) return;

      const allowed_paths = folder_scope
        ? await this.search_service.list_folder_note_paths(
            vault_id,
            folder_scope,
          )
        : null;
      if (!is_current()) return;
      const hits = allowed_paths
        ? pipeline_hits.filter((h) => allowed_paths.has(h.note.path))
        : pipeline_hits;

      let vault_snapshot = this.graph_store.vault_snapshot;
      if (!vault_snapshot) {
        vault_snapshot = await this.graph_port.load_vault_graph(vault_id);
        this.graph_store.set_vault_snapshot(vault_snapshot);
        if (!is_current()) return;
      }
      const scoped_snapshot = allowed_paths
        ? {
            ...vault_snapshot,
            nodes: vault_snapshot.nodes.filter((n) =>
              allowed_paths.has(n.path),
            ),
            edges: vault_snapshot.edges.filter(
              (e) => allowed_paths.has(e.source) && allowed_paths.has(e.target),
            ),
          }
        : vault_snapshot;

      const subgraph_hits: SearchSubgraphHit[] = hits.map((h) => {
        const hit: SearchSubgraphHit = {
          path: h.note.path,
          title: h.note.title,
          score: h.score,
          date_created_ms: h.note.ctime_ms,
          date_modified_ms: h.note.mtime_ms,
        };
        if (h.snippet) hit.snippet = h.snippet;
        if (h.note.source !== undefined) hit.source = h.note.source;
        if (h.note.file_type != null) hit.extension = h.note.file_type;
        return hit;
      });

      const semantic_boost_paths = await this.compute_semantic_boost_paths(
        vault_id,
        query,
      );
      if (!is_current()) return;

      // Read the toggle only once every other await has settled: a toggle
      // flipped mid-search must shape this result, and nothing can flip it
      // between this read and the write below except the edge fetch it gates.
      const show_semantic_edges =
        this.search_graph_store.get_instance(tab_id)?.show_semantic_edges ??
        false;
      const semantic_edges = show_semantic_edges
        ? await this.compute_search_semantic_edges(
            vault_id,
            subgraph_hits.map((h) => h.path),
            similarity_threshold,
          )
        : null;
      if (!is_current()) return;

      const smart_link_edges = this.graph_store.smart_link_edges;
      const snapshot = extract_search_subgraph(
        subgraph_hits,
        scoped_snapshot,
        semantic_edges ?? [],
        smart_link_edges,
        semantic_boost_paths ? { semantic_boost_paths } : undefined,
      );
      const auto_expanded = compute_auto_expanded_ids(snapshot);
      this.search_graph_store.set_search_result(
        tab_id,
        snapshot,
        auto_expanded,
        semantic_edges,
      );
    } catch (error) {
      if (!is_current()) return;
      log.error("Failed to execute search graph", {
        error: error_message(error),
      });
      this.search_graph_store.set_error(tab_id, error_message(error));
    }
  }

  private async compute_search_semantic_edges(
    vault_id: VaultId,
    hit_paths: string[],
    similarity_threshold?: number,
  ): Promise<SemanticEdge[]> {
    try {
      return await this.search_port.semantic_search_batch(
        vault_id,
        hit_paths,
        SEMANTIC_EDGE_KNN_LIMIT,
        similarity_threshold !== undefined
          ? 1 - similarity_threshold
          : SEMANTIC_EDGE_DISTANCE_THRESHOLD,
      );
    } catch {
      return [];
    }
  }

  // Embed the same parsed text the hybrid pipeline used so the backend's
  // single-entry embedding cache hits instead of recomputing the query
  // vector. (Scope prefixes like `title:` are search directives, not
  // content, so stripping them is also the right semantic-search input.)
  private async compute_semantic_boost_paths(
    vault_id: VaultId,
    query: string,
  ): Promise<Map<string, number> | undefined> {
    try {
      const hits = await this.search_port.semantic_search(
        vault_id,
        parse_search_query(query).text,
        20,
      );
      return new Map(hits.map((h) => [h.note.path, h.distance]));
    } catch {
      return undefined;
    }
  }

  async toggle_search_graph_semantic_edges(
    tab_id: string,
    similarity_threshold?: number,
  ): Promise<void> {
    if (!this.search_graph_store) return;
    this.search_graph_store.toggle_semantic_edges(tab_id);

    const instance = this.search_graph_store.get_instance(tab_id);
    if (!instance?.show_semantic_edges) return;
    if (instance.semantic_edges || !instance.snapshot) return;
    // An in-flight search reads the toggle before writing and fetches the
    // edges for its own result.
    if (instance.status === "loading") return;

    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;

    const revision = this.search_graph_revisions.get(tab_id) ?? 0;
    const base_snapshot = instance.snapshot;
    const hit_paths = base_snapshot.nodes
      .filter((n) => n.kind === "hit")
      .map((n) => n.path);
    const edges = await this.compute_search_semantic_edges(
      vault_id,
      hit_paths,
      similarity_threshold,
    );

    const current = this.search_graph_store.get_instance(tab_id);
    if (!this.is_current_search_graph(tab_id, revision)) return;
    if (current?.snapshot !== base_snapshot) return;
    const snapshot = apply_semantic_edges_to_snapshot(base_snapshot, edges);
    this.search_graph_store.set_snapshot(
      tab_id,
      snapshot,
      current.auto_expanded_ids,
      edges,
    );
  }

  async toggle_search_graph_smart_link_edges(tab_id: string): Promise<void> {
    if (!this.search_graph_store) return;
    this.search_graph_store.toggle_smart_link_edges(tab_id);
    if (!this.search_graph_store.get_instance(tab_id)?.show_smart_link_edges) {
      return;
    }

    if (this.graph_store.smart_link_edges.length === 0) {
      await this.load_smart_link_edges();
    }

    // Re-read after the load: whichever result is on screen now is the one
    // to decorate, and a search still in flight picks the edges up itself.
    const current = this.search_graph_store.get_instance(tab_id);
    const edges = this.graph_store.smart_link_edges;
    if (!current?.snapshot || current.status === "loading") return;
    if (current.snapshot.stats.smart_link_edge_count > 0) return;
    if (edges.length === 0) return;
    this.search_graph_store.set_snapshot(
      tab_id,
      apply_smart_link_edges_to_snapshot(current.snapshot, edges),
      current.auto_expanded_ids,
      current.semantic_edges,
    );
  }

  async ensure_search_graph(
    tab_id: string,
    query: string,
    similarity_threshold?: number,
    include_linked_sources = true,
  ): Promise<void> {
    if (!this.search_graph_store) return;
    if (this.search_graph_store.get_instance(tab_id)) return;
    this.search_graph_store.create_instance(tab_id, query);
    if (!query) return;
    await this.execute_search_graph(
      tab_id,
      query,
      similarity_threshold,
      include_linked_sources,
    );
  }

  release_search_graphs(open_tab_ids: Set<string>): void {
    for (const tab_id of this.search_graph_revisions.keys()) {
      if (!open_tab_ids.has(tab_id)) this.search_graph_revisions.delete(tab_id);
    }
    this.search_graph_store?.retain_instances(open_tab_ids);
  }

  select_search_graph_node(tab_id: string, node_id: string | null): void {
    this.search_graph_store?.select_node(tab_id, node_id);
  }

  hover_search_graph_node(tab_id: string, node_id: string | null): void {
    this.search_graph_store?.set_hovered_node(tab_id, node_id);
  }

  toggle_search_graph_user_expanded(tab_id: string, node_id: string): void {
    this.search_graph_store?.toggle_user_expanded(tab_id, node_id);
  }

  async expand_search_graph_node(
    tab_id: string,
    node_path: string,
    include_linked_sources = true,
  ): Promise<void> {
    if (!this.search_graph_store) return;
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;

    if (!this.search_graph_store.get_instance(tab_id)?.snapshot) return;
    const revision = this.search_graph_revisions.get(tab_id) ?? 0;

    try {
      const similar = await this.search_port.find_similar_notes(
        vault_id,
        node_path,
        5,
        true,
        include_linked_sources,
      );

      let vault_snapshot = this.graph_store.vault_snapshot;
      if (!vault_snapshot) {
        vault_snapshot = await this.graph_port.load_vault_graph(vault_id);
        this.graph_store.set_vault_snapshot(vault_snapshot);
      }

      if (!this.is_current_search_graph(tab_id, revision)) return;
      const instance = this.search_graph_store.get_instance(tab_id);
      if (!instance?.snapshot) return;
      if (!instance.snapshot.nodes.some((n) => n.path === node_path)) return;

      const new_hits: SearchSubgraphHit[] = similar.map((h) => ({
        path: h.note.path,
        title: h.note.title,
        score: h.distance,
      }));

      const merged = merge_expansion_into_snapshot(
        instance.snapshot,
        new_hits,
        vault_snapshot,
      );
      const auto_expanded = compute_auto_expanded_ids(merged);
      this.search_graph_store.set_snapshot(
        tab_id,
        merged,
        auto_expanded,
        instance.semantic_edges,
      );
    } catch (error) {
      log.error("Failed to expand search graph node", {
        error: error_message(error),
      });
    }
  }
}
