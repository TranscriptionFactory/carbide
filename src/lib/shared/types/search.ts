import type { NoteMeta } from "$lib/shared/types/note";
import type { CommandDefinition } from "$lib/features/search";

export type { SearchCommandDefinition } from "$lib/features/search";

export type SearchSettingDefinition = {
  key: string;
  label: string;
  description: string;
  category: string;
  keywords: string[];
};

export type SearchScope = "all" | "path" | "title" | "content";
export type SearchDomain =
  | "notes"
  | "commands"
  | "planned"
  | "headings"
  | "tags"
  | "line";
export type OmnibarScope = "current_vault" | "all_vaults";
export type OmnibarFileTypeFilter =
  | "markdown"
  | "pdf"
  | "html"
  | "epub"
  | "code"
  | "canvas"
  | "image";
export type OmnibarSortMode = "relevance" | "name" | "recency";
export type OmnibarKindFilter = "notes" | "commands" | "settings" | "folders";

export type SearchQuery = {
  raw: string;
  text: string;
  scope: SearchScope;
  domain: SearchDomain;
  path_filter?: string;
};

export type SearchQueryInput = Pick<
  SearchQuery,
  "raw" | "text" | "scope" | "path_filter"
>;

export type DateRange = { start_ms: number; end_ms: number };

// A note-path restriction resolved by the caller before searching: `paths`
// exact-matches, `prefixes` matches a leading segment. A note is in scope if
// it matches either list.
export type ScopeFilter = { paths: string[]; prefixes: string[] };

export type NoteSearchHit = {
  note: NoteMeta;
  score: number;
  line?: number | undefined;
  snippet?: string | undefined;
  snippet_page?: number | undefined;
};

export type PlannedLinkSuggestion = {
  target_path: string;
  ref_count: number;
};

export type OrphanLink = PlannedLinkSuggestion;

export type ExistingWikiSuggestion = {
  kind: "existing";
  note: NoteMeta;
  score: number;
};

export type PlannedWikiSuggestion = {
  kind: "planned";
  target_path: string;
  ref_count: number;
  score: number;
};

export type SessionWikiSuggestion = {
  kind: "session";
  id: string;
  title: string;
};

export type WikiSuggestion =
  | ExistingWikiSuggestion
  | PlannedWikiSuggestion
  | SessionWikiSuggestion;

export type InFileMatch = {
  line: number;
  column: number;
  length: number;
  context: string;
};

type IndexProgressMeta = {
  mode?: "smart" | "dumb";
  run_id?: number;
  queued_work_items?: number;
};

export type IndexProgressEvent =
  | ({ status: "started"; vault_id: string; total: number } & IndexProgressMeta)
  | ({
      status: "progress";
      vault_id: string;
      indexed: number;
      total: number;
    } & IndexProgressMeta)
  | ({
      status: "completed";
      vault_id: string;
      indexed: number;
      elapsed_ms: number;
    } & IndexProgressMeta)
  | ({ status: "failed"; vault_id: string; error: string } & IndexProgressMeta);

export type SemanticSearchHit = {
  note: NoteMeta;
  distance: number;
};

export type HitSource = "fts" | "vector" | "both";

export type HybridSearchHit = {
  note: NoteMeta;
  score: number;
  line?: number | undefined;
  snippet?: string | undefined;
  snippet_page?: number | undefined;
  source: HitSource;
  matched_section?: { start_line: number; end_line: number } | undefined;
};

// Why a search ranked by keywords alone. Null when the embedding model took part.
export type KeywordOnlyReason =
  | "model_loading"
  | "embeddings_disabled"
  | "model_failed";

export type HybridSearchResponse = {
  hits: HybridSearchHit[];
  keyword_only: KeywordOnlyReason | null;
};

export type BlockSectionHit = {
  note: NoteMeta;
  heading_id: string;
  heading: string;
  start_line: number;
  end_line: number;
  // The part of the section that is nearest the query. Absent when the section
  // was embedded as one part, or its text changed after that.
  matched_lines?: { start_line: number; end_line: number } | undefined;
  distance: number;
};

export type EmbeddingStatus = {
  /** Every indexed file, embeddable or not. */
  total_notes: number;
  /** Raw `note_embeddings` rows, stale and out-of-scope vectors included. */
  embedded_notes: number;
  /**
   * The part of `total_notes` the embed pass selects under the resolved scope.
   * Readiness is measured against this, not against `total_notes`: attachments,
   * code outside the `all` scope, and empty notes are never embedded.
   */
  eligible_notes: number;
  /** How much of `eligible_notes` has a vector; never exceeds it. */
  embedded_eligible_notes: number;
  /**
   * Notes the pass deliberately skips: attachments, code outside the `all`
   * scope and empty notes are ineligible by construction. The eligible notes an
   * ended pass did not reach are the `eligible_notes - embedded_eligible_notes`
   * deficit instead.
   */
  skipped_notes: number;
  /**
   * Whether an embedding attempt has ended under the scope resolved now. False
   * before the first attempt ends, so idle startup is not read as finished.
   */
  embed_attempt_completed: boolean;
  /**
   * False only when both note and block embedding are switched off, so no pass
   * can do any work. Readiness has nothing pending to report then.
   */
  embedding_enabled: boolean;
  model_version: string;
  is_embedding: boolean;
};

export type EmbeddingProgressEvent =
  | { status: "started"; vault_id: string; total: number }
  | {
      status: "progress";
      vault_id: string;
      embedded: number;
      total: number;
    }
  | {
      status: "completed";
      vault_id: string;
      embedded: number;
      elapsed_ms: number;
    }
  | { status: "failed"; vault_id: string; error: string }
  | { status: "block_started"; vault_id: string; total: number }
  | {
      status: "block_progress";
      vault_id: string;
      embedded: number;
      total: number;
    }
  | { status: "block_completed"; vault_id: string; embedded: number };

export type OmnibarItem =
  | {
      kind: "note";
      note: NoteMeta;
      score: number;
      snippet?: string | undefined;
      snippet_page?: number | undefined;
      // The zero-based line of the match, as `note_open` takes it.
      line?: number | undefined;
      source?: HitSource | undefined;
    }
  | {
      kind: "cross_vault_note";
      note: NoteMeta;
      vault_id: string;
      vault_name: string;
      vault_note_count?: number | null;
      vault_last_opened_at?: number | null;
      vault_is_available?: boolean;
      score: number;
      snippet?: string | undefined;
      snippet_page?: number | undefined;
      // The zero-based line of the match, as `note_open` takes it.
      line?: number | undefined;
    }
  | {
      kind: "planned_note";
      target_path: string;
      ref_count: number;
      score: number;
    }
  | { kind: "command"; command: CommandDefinition; score: number }
  | { kind: "setting"; setting: SearchSettingDefinition; score: number }
  | { kind: "recent_note"; note: NoteMeta }
  | { kind: "folder"; path: string }
  | { kind: "create_note"; title: string }
  | { kind: "heading"; heading_id: string; text: string; level: number }
  | { kind: "tag"; tag: string; count: number }
  | { kind: "line"; line: number }
  | { kind: "hint"; message: string };
