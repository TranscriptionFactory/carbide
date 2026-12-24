import type { VaultId, NoteId } from "$lib/shared/types/ids";
import type {
  NoteSearchHit,
  OrphanLink,
  PlannedLinkSuggestion,
  SearchQuery,
  WikiSuggestion,
  IndexProgressEvent,
  SemanticSearchHit,
  HybridSearchResponse,
  BlockSectionHit,
  EmbeddingStatus,
  EmbeddingProgressEvent,
  SearchQueryInput,
  DateRange,
  ScopeFilter,
} from "$lib/shared/types/search";
import type { NoteMeta } from "$lib/shared/types/note";
import type { AttachmentLink } from "$lib/features/links";
import type { ExternalLink } from "$lib/features/links";
import type {
  SmartLinkRuleGroup,
  SmartLinkSuggestion,
} from "$lib/features/smart_links";
import type { FileCache } from "$lib/features/metadata";

export type { IndexProgressEvent };

export type HeadingMatch = {
  note_path: string;
  level: number;
  text: string;
  line: number;
  heading_path: string;
  score: number;
};

// Filter for the `sections` query noun. Field names keep the Rust struct's
// snake_case, like every other command payload in this port.
export type SectionFilter = {
  title?: string;
  title_is_regex?: boolean;
  level_min?: number;
  level_max?: number;
  path_prefix?: string;
  /** Matches this heading path and everything nested under it. */
  heading_path_under?: string;
  min_words?: number;
  /** Restricts the scan to these note paths. */
  paths?: string[];
  limit: number;
};

// One heading (or implicit preamble) section, lines 0-based.
export type SectionHit = {
  note: NoteMeta;
  heading_id: string;
  title: string;
  level: number;
  heading_path: string;
  start_line: number;
  end_line: number;
  word_count: number;
};

export type NoteStats = {
  word_count: number;
  char_count: number;
  heading_count: number;
  outlink_count: number;
  reading_time_secs: number;
  task_count: number;
  tasks_done: number;
  tasks_todo: number;
  next_due_date: string | null;
  last_indexed_at: number;
};

export type NoteLinksSnapshot = {
  backlinks: NoteMeta[];
  outlinks: NoteMeta[];
  orphan_links: OrphanLink[];
  attachments: AttachmentLink[];
};

export type LocalNoteLinksSnapshot = {
  outlink_paths: string[];
  external_links: ExternalLink[];
};

export type RewriteResult = {
  markdown: string;
  changed: boolean;
};

// `score` is a cosine similarity (higher is closer), unlike the `distance`
// every other hit type carries.
export type MissingLinkHit = {
  source_heading_id: string;
  source_start_line: number;
  source_end_line: number;
  target_path: string;
  score: number;
};

export interface SearchPort {
  search_notes(
    vault_id: VaultId,
    query: SearchQuery,
    limit?: number,
    include_linked?: boolean,
  ): Promise<NoteSearchHit[]>;
  suggest_wiki_links(
    vault_id: VaultId,
    query: string,
    limit?: number,
  ): Promise<WikiSuggestion[]>;
  suggest_planned_links(
    vault_id: VaultId,
    query: string,
    limit?: number,
  ): Promise<PlannedLinkSuggestion[]>;
  get_note_links_snapshot(
    vault_id: VaultId,
    note_path: string,
  ): Promise<NoteLinksSnapshot>;
  extract_local_note_links(
    vault_id: VaultId,
    note_path: string,
    markdown: string,
  ): Promise<LocalNoteLinksSnapshot>;
  find_link_sources(
    vault_id: VaultId,
    target_map: Record<string, string>,
  ): Promise<string[]>;
  rewrite_note_links(
    vault_id: VaultId,
    markdown: string,
    old_source_path: string,
    new_source_path: string,
    target_map: Record<string, string>,
  ): Promise<RewriteResult>;
  resolve_note_link(
    source_path: string,
    raw_target: string,
  ): Promise<string | null>;
  resolve_wiki_link(
    source_path: string,
    raw_target: string,
  ): Promise<string | null>;
  find_similar_notes(
    vault_id: VaultId,
    note_path: string,
    limit?: number,
    exclude_already_linked?: boolean,
    include_linked_sources?: boolean,
  ): Promise<SemanticSearchHit[]>;
  find_missing_links(
    vault_id: VaultId,
    note_path: string,
    k?: number,
    min_score?: number,
  ): Promise<MissingLinkHit[]>;
  semantic_search(
    vault_id: VaultId,
    query: string,
    limit?: number,
  ): Promise<SemanticSearchHit[]>;
  hybrid_search(
    vault_id: VaultId,
    query: SearchQueryInput,
    limit?: number,
    date_range?: DateRange | null,
    include_linked?: boolean,
    scope?: ScopeFilter | null,
    rerank?: boolean,
  ): Promise<HybridSearchResponse>;
  search_blocks(
    vault_id: VaultId,
    query: string,
    limit?: number,
    date_range?: DateRange | null,
    scope?: ScopeFilter | null,
    include_linked?: boolean,
  ): Promise<BlockSectionHit[]>;
  semantic_search_batch(
    vault_id: VaultId,
    paths: string[],
    limit: number,
    distance_threshold: number,
  ): Promise<{ source: string; target: string; distance: number }[]>;
  get_embedding_status(vault_id: VaultId): Promise<EmbeddingStatus>;
  rebuild_embeddings(vault_id: VaultId): Promise<void>;
  get_note_stats(vault_id: VaultId, note_path: string): Promise<NoteStats>;
  get_indexed_body(
    vault_id: VaultId,
    note_path: string,
  ): Promise<string | null>;
  get_file_cache(vault_id: VaultId, note_path: string): Promise<FileCache>;
  search_headings(
    vault_id: VaultId,
    query: string,
    limit?: number,
  ): Promise<HeadingMatch[]>;
  query_sections(
    vault_id: VaultId,
    filter: SectionFilter,
  ): Promise<SectionHit[]>;
  load_smart_link_rules(vault_id: VaultId): Promise<SmartLinkRuleGroup[]>;
  save_smart_link_rules(
    vault_id: VaultId,
    rules: SmartLinkRuleGroup[],
  ): Promise<void>;
  compute_smart_link_suggestions(
    vault_id: VaultId,
    note_path: string,
    limit?: number,
  ): Promise<SmartLinkSuggestion[]>;
  compute_smart_link_vault_edges(
    vault_id: VaultId,
    min_score?: number,
    per_note_limit?: number,
  ): Promise<SmartLinkVaultEdge[]>;
}

export type SmartLinkVaultEdge = {
  sourcePath: string;
  targetPath: string;
  score: number;
  rules: { ruleId: string; rawScore: number }[];
};

export interface WorkspaceIndexPort {
  cancel_index(vault_id: VaultId): Promise<void>;
  sync_index(vault_id: VaultId): Promise<void>;
  sync_index_paths(
    vault_id: VaultId,
    changed_paths: string[],
    removed_paths: string[],
  ): Promise<void>;
  rebuild_index(vault_id: VaultId): Promise<void>;
  list_note_paths_by_prefix(
    vault_id: VaultId,
    prefix: string,
  ): Promise<string[]>;
  find_notes_by_name(
    vault_id: VaultId,
    query: string,
    limit?: number,
  ): Promise<string[]>;
  upsert_note(vault_id: VaultId, note_id: NoteId): Promise<void>;
  remove_note(vault_id: VaultId, note_id: NoteId): Promise<void>;
  remove_notes(vault_id: VaultId, note_ids: NoteId[]): Promise<void>;
  rename_note_path(
    vault_id: VaultId,
    old_path: NoteId,
    new_path: NoteId,
  ): Promise<void>;
  remove_notes_by_prefix(vault_id: VaultId, prefix: string): Promise<void>;
  rename_folder_paths(
    vault_id: VaultId,
    old_prefix: string,
    new_prefix: string,
  ): Promise<void>;
  subscribe_index_progress(
    callback: (event: IndexProgressEvent) => void,
  ): () => void;
  subscribe_vault_scan_stats(
    callback: (event: {
      vault_id: string;
      note_count: number;
      folder_count: number;
    }) => void,
  ): () => void;
  subscribe_embedding_progress(
    callback: (event: EmbeddingProgressEvent) => void,
  ): () => void;
  rebuild_embeddings(vault_id: VaultId): Promise<void>;
  embed_sync(vault_id: VaultId): Promise<void>;
}
