import type { KeywordOnlyReason as TauriKeywordOnlyReason } from "$lib/generated/bindings";
import type {
  HeadingMatch,
  LocalNoteLinksSnapshot,
  MissingLinkHit,
  NoteLinksSnapshot,
  NoteStats,
  RewriteResult,
  SearchPort,
  SectionFilter,
  SectionHit,
  SmartLinkVaultEdge,
} from "$lib/features/search/ports";
import type { FileCache } from "$lib/features/metadata";
import type {
  SmartLinkRuleGroup,
  SmartLinkSuggestion,
} from "$lib/features/smart_links";
import type { VaultId, NoteId } from "$lib/shared/types/ids";
import type {
  NoteSearchHit,
  PlannedLinkSuggestion,
  SearchQuery,
  WikiSuggestion,
  SemanticSearchHit,
  HybridSearchResponse,
  BlockSectionHit,
  EmbeddingStatus,
  HitSource,
  SearchQueryInput,
  DateRange,
  ScopeFilter,
} from "$lib/shared/types/search";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";

type TauriNoteMeta = {
  id: string;
  path: string;
  title: string;
  name: string;
  // Optional because IndexNoteMeta defaults it: the bulk sync diff does not
  // select the column, and a row indexed before content_snippet existed has
  // none. Absent means unknown, never blank.
  blurb?: string;
  mtime_ms: number;
  ctime_ms: number;
  size_bytes: number;
  file_type: string | null;
};

type TauriSearchHit = {
  note: TauriNoteMeta;
  score: number;
  snippet: string | null;
  snippet_page: number | null;
  line?: number | null;
};

type TauriSuggestionHit = {
  note: TauriNoteMeta;
  score: number;
};

type TauriPlannedSuggestionHit = {
  target_path: string;
  ref_count: number;
};

type TauriOrphanLink = {
  target_path: string;
  ref_count: number;
};

type TauriAttachmentLink = {
  target_path: string;
  display_text: string;
};

type TauriLinksSnapshot = {
  backlinks: TauriNoteMeta[];
  outlinks: TauriNoteMeta[];
  orphan_links: TauriOrphanLink[];
  attachments: TauriAttachmentLink[];
};

type TauriSemanticSearchHit = {
  note: TauriNoteMeta;
  distance: number;
};

type TauriHybridSearchResponse = {
  hits: TauriHybridSearchHit[];
  keyword_only: TauriKeywordOnlyReason | null;
};

type TauriHybridSearchHit = {
  note: TauriNoteMeta;
  score: number;
  snippet: string | null;
  snippet_page: number | null;
  line?: number | null;
  source: HitSource;
  matched_section?: { start_line: number; end_line: number } | null;
};

type TauriBlockSectionHit = {
  note: TauriNoteMeta;
  heading_id: string;
  heading: string;
  start_line: number;
  end_line: number;
  matched_lines?: { start_line: number; end_line: number } | null;
  distance: number;
};

type TauriEmbeddingStatus = {
  total_notes: number;
  embedded_notes: number;
  eligible_notes: number;
  embedded_eligible_notes: number;
  skipped_notes: number;
  embed_attempt_completed: boolean;
  embedding_enabled: boolean;
  model_version: string;
  is_embedding: boolean;
};

type TauriExternalLink = {
  url: string;
  text: string;
};

type TauriLocalLinksSnapshot = {
  outlink_paths: string[];
  external_links: TauriExternalLink[];
};

function to_note_meta(hit: TauriNoteMeta) {
  return {
    id: hit.id as NoteId,
    path: hit.path as NoteId,
    title: hit.title,
    name: hit.name,
    blurb: hit.blurb ?? "",
    mtime_ms: hit.mtime_ms,
    ctime_ms: hit.ctime_ms,
    size_bytes: hit.size_bytes,
    file_type: hit.file_type,
  };
}

function map_existing_wiki_suggestions(
  hits: TauriSuggestionHit[],
): WikiSuggestion[] {
  return hits.map((hit) => ({
    kind: "existing" as const,
    note: to_note_meta(hit.note),
    score: hit.score,
  }));
}

function map_planned_link_suggestions(
  hits: TauriPlannedSuggestionHit[],
): PlannedLinkSuggestion[] {
  return hits.map((hit) => ({
    target_path: hit.target_path,
    ref_count: hit.ref_count,
  }));
}

function map_note_links_snapshot(
  snapshot: TauriLinksSnapshot,
): NoteLinksSnapshot {
  return {
    backlinks: snapshot.backlinks.map(to_note_meta),
    outlinks: snapshot.outlinks.map(to_note_meta),
    orphan_links: snapshot.orphan_links.map((orphan) => ({
      target_path: orphan.target_path,
      ref_count: orphan.ref_count,
    })),
    attachments: snapshot.attachments.map((a) => ({
      target_path: a.target_path,
      display_text: a.display_text,
    })),
  };
}

function map_local_note_links_snapshot(
  snapshot: TauriLocalLinksSnapshot,
): LocalNoteLinksSnapshot {
  return {
    outlink_paths: snapshot.outlink_paths,
    external_links: snapshot.external_links.map((link) => ({
      url: link.url,
      text: link.text,
    })),
  };
}

export function create_search_tauri_adapter(): SearchPort {
  const invoke_search = <Result>(
    command: string,
    payload: Record<string, unknown>,
  ) => tauri_invoke<Result>(command, payload);

  return {
    async search_notes(
      vault_id: VaultId,
      query: SearchQuery,
      limit = 50,
      include_linked = true,
    ): Promise<NoteSearchHit[]> {
      const hits = await invoke_search<TauriSearchHit[]>("index_search", {
        vaultId: vault_id,
        query,
        limit,
        includeLinked: include_linked,
      });
      return hits.slice(0, limit).map((hit) => ({
        note: to_note_meta(hit.note),
        score: hit.score,
        snippet: hit.snippet ?? undefined,
        snippet_page: hit.snippet_page ?? undefined,
        line: hit.line ?? undefined,
      }));
    },

    async suggest_wiki_links(
      vault_id: VaultId,
      query: string,
      limit = 15,
    ): Promise<WikiSuggestion[]> {
      const hits = await invoke_search<TauriSuggestionHit[]>("index_suggest", {
        vaultId: vault_id,
        query,
        limit,
      });
      return map_existing_wiki_suggestions(hits);
    },

    async suggest_planned_links(
      vault_id: VaultId,
      query: string,
      limit = 15,
    ): Promise<PlannedLinkSuggestion[]> {
      const hits = await invoke_search<TauriPlannedSuggestionHit[]>(
        "index_suggest_planned",
        {
          vaultId: vault_id,
          query,
          limit,
        },
      );
      return map_planned_link_suggestions(hits);
    },

    async get_note_links_snapshot(
      vault_id: VaultId,
      note_path: string,
    ): Promise<NoteLinksSnapshot> {
      const snapshot = await invoke_search<TauriLinksSnapshot>(
        "index_note_links_snapshot",
        {
          vaultId: vault_id,
          noteId: note_path,
        },
      );
      return map_note_links_snapshot(snapshot);
    },

    async extract_local_note_links(
      vault_id: VaultId,
      note_path: string,
      markdown: string,
    ): Promise<LocalNoteLinksSnapshot> {
      const snapshot = await invoke_search<TauriLocalLinksSnapshot>(
        "index_extract_local_note_links",
        {
          vaultId: vault_id,
          noteId: note_path,
          markdown,
        },
      );
      return map_local_note_links_snapshot(snapshot);
    },

    async find_link_sources(
      vault_id: VaultId,
      target_map: Record<string, string>,
    ): Promise<string[]> {
      return invoke_search<string[]>("find_link_sources", {
        vaultId: vault_id,
        targetMap: target_map,
      });
    },

    async rewrite_note_links(
      vault_id: VaultId,
      markdown: string,
      old_source_path: string,
      new_source_path: string,
      target_map: Record<string, string>,
    ): Promise<RewriteResult> {
      return invoke_search<RewriteResult>("rewrite_note_links", {
        vaultId: vault_id,
        markdown,
        oldSourcePath: old_source_path,
        newSourcePath: new_source_path,
        targetMap: target_map,
      });
    },

    async resolve_note_link(
      source_path: string,
      raw_target: string,
    ): Promise<string | null> {
      return invoke_search<string | null>("resolve_note_link", {
        sourcePath: source_path,
        rawTarget: raw_target,
      });
    },

    async resolve_wiki_link(
      source_path: string,
      raw_target: string,
    ): Promise<string | null> {
      return invoke_search<string | null>("resolve_wiki_link", {
        sourcePath: source_path,
        rawTarget: raw_target,
      });
    },

    async find_similar_notes(
      vault_id: VaultId,
      note_path: string,
      limit = 5,
      exclude_already_linked = true,
      include_linked_sources = true,
    ): Promise<SemanticSearchHit[]> {
      const hits = await invoke_search<TauriSemanticSearchHit[]>(
        "find_similar_notes",
        {
          vaultId: vault_id,
          notePath: note_path,
          limit,
          excludeAlreadyLinked: exclude_already_linked,
          includeLinkedSources: include_linked_sources,
        },
      );
      return hits.map((hit) => ({
        note: to_note_meta(hit.note),
        distance: hit.distance,
      }));
    },

    find_missing_links(
      vault_id: VaultId,
      note_path: string,
      k = 3,
      min_score = 0.6,
    ): Promise<MissingLinkHit[]> {
      return invoke_search<MissingLinkHit[]>("find_missing_links", {
        vaultId: vault_id,
        notePath: note_path,
        k,
        minScore: min_score,
      });
    },

    async semantic_search(
      vault_id: VaultId,
      query: string,
      limit = 20,
    ): Promise<SemanticSearchHit[]> {
      const hits = await invoke_search<TauriSemanticSearchHit[]>(
        "semantic_search",
        {
          vaultId: vault_id,
          query,
          limit,
        },
      );
      return hits.map((hit) => ({
        note: to_note_meta(hit.note),
        distance: hit.distance,
      }));
    },

    async hybrid_search(
      vault_id: VaultId,
      query: SearchQueryInput,
      limit = 20,
      date_range: DateRange | null = null,
      include_linked = true,
      scope: ScopeFilter | null = null,
      rerank = false,
    ): Promise<HybridSearchResponse> {
      const response = await invoke_search<TauriHybridSearchResponse>(
        "hybrid_search",
        {
          vaultId: vault_id,
          query,
          limit,
          dateRange: date_range,
          includeLinked: include_linked,
          scope,
          rerank,
        },
      );
      return {
        hits: response.hits.map((hit) => ({
          note: to_note_meta(hit.note),
          score: hit.score,
          snippet: hit.snippet ?? undefined,
          snippet_page: hit.snippet_page ?? undefined,
          line: hit.line ?? undefined,
          source: hit.source,
          matched_section: hit.matched_section ?? undefined,
        })),
        keyword_only: response.keyword_only,
      };
    },

    async search_blocks(
      vault_id: VaultId,
      query: string,
      limit = 15,
      date_range: DateRange | null = null,
      scope: ScopeFilter | null = null,
      include_linked = true,
    ): Promise<BlockSectionHit[]> {
      const hits = await invoke_search<TauriBlockSectionHit[]>(
        "search_blocks",
        {
          vaultId: vault_id,
          query,
          limit,
          dateRange: date_range,
          scope,
          includeLinked: include_linked,
        },
      );
      return hits.map((hit) => ({
        note: to_note_meta(hit.note),
        heading_id: hit.heading_id,
        heading: hit.heading,
        start_line: hit.start_line,
        end_line: hit.end_line,
        matched_lines: hit.matched_lines ?? undefined,
        distance: hit.distance,
      }));
    },

    async semantic_search_batch(
      vault_id: VaultId,
      paths: string[],
      limit: number,
      distance_threshold: number,
    ): Promise<{ source: string; target: string; distance: number }[]> {
      return invoke_search<
        { source: string; target: string; distance: number }[]
      >("semantic_search_batch", {
        vaultId: vault_id,
        paths,
        limit,
        distanceThreshold: distance_threshold,
      });
    },

    async get_embedding_status(vault_id: VaultId): Promise<EmbeddingStatus> {
      return invoke_search<TauriEmbeddingStatus>("get_embedding_status", {
        vaultId: vault_id,
      });
    },

    async rebuild_embeddings(vault_id: VaultId): Promise<void> {
      await invoke_search<undefined>("rebuild_embeddings", {
        vaultId: vault_id,
      });
    },

    async get_note_stats(
      vault_id: VaultId,
      note_path: string,
    ): Promise<NoteStats> {
      return invoke_search<NoteStats>("get_note_stats", {
        vaultId: vault_id,
        notePath: note_path,
      });
    },

    async get_indexed_body(
      vault_id: VaultId,
      note_path: string,
    ): Promise<string | null> {
      return invoke_search<string | null>("get_indexed_body", {
        vaultId: vault_id,
        notePath: note_path,
      });
    },

    async get_file_cache(
      vault_id: VaultId,
      note_path: string,
    ): Promise<FileCache> {
      return invoke_search<FileCache>("note_get_file_cache", {
        vaultId: vault_id,
        notePath: note_path,
      });
    },

    async search_headings(
      vault_id: VaultId,
      query: string,
      limit?: number,
    ): Promise<HeadingMatch[]> {
      return invoke_search<HeadingMatch[]>("search_headings", {
        vaultId: vault_id,
        query,
        limit: limit ?? 20,
      });
    },

    async query_sections(
      vault_id: VaultId,
      filter: SectionFilter,
    ): Promise<SectionHit[]> {
      return invoke_search<SectionHit[]>("index_query_sections", {
        vaultId: vault_id,
        filter,
      });
    },

    async load_smart_link_rules(
      vault_id: VaultId,
    ): Promise<SmartLinkRuleGroup[]> {
      return invoke_search<SmartLinkRuleGroup[]>("smart_links_load_rules", {
        vaultId: vault_id,
      });
    },

    async save_smart_link_rules(
      vault_id: VaultId,
      rules: SmartLinkRuleGroup[],
    ): Promise<void> {
      await invoke_search<undefined>("smart_links_save_rules", {
        vaultId: vault_id,
        rules,
      });
    },

    async compute_smart_link_suggestions(
      vault_id: VaultId,
      note_path: string,
      limit = 20,
    ): Promise<SmartLinkSuggestion[]> {
      return invoke_search<SmartLinkSuggestion[]>(
        "smart_links_compute_suggestions",
        {
          vaultId: vault_id,
          notePath: note_path,
          limit,
        },
      );
    },

    async compute_smart_link_vault_edges(
      vault_id: VaultId,
      min_score?: number,
      per_note_limit?: number,
    ): Promise<SmartLinkVaultEdge[]> {
      return invoke_search<SmartLinkVaultEdge[]>(
        "smart_links_compute_vault_edges",
        {
          vaultId: vault_id,
          minScore: min_score ?? null,
          perNoteLimit: per_note_limit ?? null,
        },
      );
    },
  };
}
