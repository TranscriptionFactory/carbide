import { create_logger } from "$lib/shared/utils/logger";
import { error_message } from "$lib/shared/utils/error_message";
import type { VaultStore } from "$lib/features/vault";
import type { SearchPort } from "$lib/features/search";
import type { NotesPort } from "$lib/features/note";
import type { TagPort } from "$lib/features/tags";
import type { BaseFilter, BasesPort } from "$lib/features/bases";
import type { NoteId, VaultId } from "$lib/shared/types/ids";
import { is_linked_note_path, type NoteMeta } from "$lib/shared/types/note";
import { find_mentioned_note } from "$lib/features/rag/domain/mentioned_note";
import { analyze_query } from "$lib/features/rag/domain/rag_query_analysis";
import { derive_rag_readiness } from "$lib/features/rag/domain/rag_readiness";
import type { RagReadiness } from "$lib/features/rag/types/rag_readiness";
import type {
  RetrievalOutcome,
  RetrievalRequest,
  RetrievalScope,
  RetrievedNote,
} from "$lib/features/rag/types/retrieval_contract";
import type {
  BlockSectionHit,
  DateRange,
  HitSource,
  HybridSearchHit,
  KeywordOnlyReason,
  ScopeFilter,
} from "$lib/shared/types/search";

const log = create_logger("retrieval_service");

const DEFAULT_RETRIEVE_LIMIT = 15;
// A scope cannot be part of the listing query, so it filters the listed rows.
const SCOPED_LISTING_LIMIT = 10000;
const CITED_NOTE_BOOST = 1.25;
// The index ranks by similar words, so the named note is not always the first.
const MENTION_CANDIDATE_LIMIT = 50;
// The note leg already fuses FTS and note-level embeddings by Reciprocal Rank
// Fusion with this K (hybrid.rs:78). Reusing it makes a block-derived term
// commensurate with the score a note carries out of hybrid search, so the two
// lists can be added instead of compared across scales.
const RRF_K = 60;

class RagScopeError extends Error {
  constructor(readonly label: string) {
    super(`scope:${label}`);
    this.name = "RagScopeError";
  }
}

type LineRange = { start_line: number; end_line: number };

type RetrievalHit = {
  note_path: string;
  note_id: NoteId;
  title: string;
  score: number;
  source: HitSource;
  matched_section?: LineRange | undefined;
  matched_lines: LineRange[];
  sections?: LineRange[];
};

type SearchResult = {
  hits: RetrievalHit[];
  keyword_only?: KeywordOnlyReason | undefined;
};

type WindowSearchResult = SearchResult & {
  window?: { applied: boolean; keyword_only: boolean };
};

function note_to_hit(hit: HybridSearchHit): RetrievalHit {
  return {
    note_path: hit.note.path,
    note_id: hit.note.id,
    title: hit.note.title,
    score: hit.score,
    source: hit.source,
    matched_section: hit.matched_section,
    matched_lines:
      hit.line === undefined
        ? []
        : [{ start_line: hit.line, end_line: hit.line }],
  };
}

function listed_to_hit(note: NoteMeta, rank: number): RetrievalHit {
  return {
    note_path: note.path,
    note_id: note.id,
    title: note.title,
    score: 1 / (RRF_K + rank + 1),
    source: "both",
    matched_lines: [],
  };
}

function is_same_range(a: LineRange, b: LineRange): boolean {
  return a.start_line === b.start_line && a.end_line === b.end_line;
}

// The section that matched the words goes first: the assembler cuts a long
// block after its head, so what comes first is the last to be lost.
function with_matched_section(hit: RetrievalHit): RetrievalHit {
  const { matched_section: matched, sections } = hit;
  if (!matched || !sections) return hit;
  return {
    ...hit,
    sections: [
      matched,
      ...sections.filter((section) => !is_same_range(section, matched)),
    ],
  };
}

// The block list is a third ranked list over the same vault, fused at note
// level: a note the note leg missed enters on its best section alone, and a
// note both legs found rises above one only a keyword matched.
function fuse_block_ranking(
  notes: RetrievalHit[],
  blocks: BlockSectionHit[],
): RetrievalHit[] {
  const by_path = new Map<string, RetrievalHit>(
    notes.map((hit) => [hit.note_path, hit]),
  );

  const ranked_paths = new Set<string>();
  const nearest_first = [...blocks].sort((a, b) => a.distance - b.distance);
  for (const block of nearest_first) {
    const hit = by_path.get(block.note.path) ?? {
      note_path: block.note.path,
      note_id: block.note.id,
      title: block.note.title,
      score: 0,
      source: "vector" as HitSource,
      matched_lines: [],
    };
    if (!ranked_paths.has(block.note.path)) {
      ranked_paths.add(block.note.path);
      hit.score += 1 / (RRF_K + ranked_paths.size);
    }
    (hit.sections ??= []).push({
      start_line: block.start_line,
      end_line: block.end_line,
    });
    if (block.matched_lines) hit.matched_lines.push(block.matched_lines);
    by_path.set(block.note.path, hit);
  }

  return [...by_path.values()].map(with_matched_section);
}

function boost_cited_notes(
  hits: RetrievalHit[],
  boost_paths: string[],
): RetrievalHit[] {
  if (boost_paths.length === 0) return hits;
  const boosted = new Set(boost_paths);
  return hits
    .map((hit) =>
      boosted.has(hit.note_path)
        ? { ...hit, score: hit.score * CITED_NOTE_BOOST }
        : hit,
    )
    .sort((a, b) => b.score - a.score);
}

// Only Markdown is indexed as written. For every other file the index holds the
// text that was extracted, and the section lines refer to that text.
function is_markdown_file(path: string): boolean {
  return !is_linked_note_path(path) && path.toLowerCase().endsWith(".md");
}

const PINNED_SOURCE = "pinned";
const RETRIEVED_SOURCE = "retrieved";

function compare_ids(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

// Mention order is intrinsic to the question, so pinned ids encode it. Padded,
// because ids break score ties lexicographically: "pinned:10" must not sort
// ahead of "pinned:2".
function pinned_block_id(rank: number): string {
  return `${PINNED_SOURCE}:${String(rank).padStart(3, "0")}`;
}

// Retrieval order is not intrinsic — the same vault can return the same hits in
// any order — so a retrieved id is keyed by what the hit *is*. Ranking by
// position here would leak search order into the assembled context.
function retrieved_block_id(hit: RetrievalHit): string {
  const sections = (hit.sections ?? [])
    .map(
      (section) => `#${String(section.start_line)}-${String(section.end_line)}`,
    )
    .join("");
  return `${RETRIEVED_SOURCE}:${hit.note_path}${sections}`;
}

// Sorting by the assembler's own key keeps the read bound from changing the
// answer.
function take_top(hits: RetrievalHit[], limit: number): RetrievalHit[] {
  return [...hits]
    .sort(
      (a, b) =>
        b.score - a.score ||
        compare_ids(retrieved_block_id(a), retrieved_block_id(b)),
    )
    .slice(0, limit);
}

function titles_without_text(
  mentioned: RetrievalHit[],
  read: RetrievedNote[],
): string[] {
  const with_text = new Set(
    read
      .filter((note) => note.markdown.trim() !== "")
      .map((note) => note.note_path),
  );
  return mentioned
    .filter((hit) => !with_text.has(hit.note_path))
    .map((hit) => hit.title);
}

function name_unread(titles: string[]): { unread_mentions?: string[] } {
  return titles.length > 0 ? { unread_mentions: titles } : {};
}

export class RetrievalService {
  constructor(
    private readonly search_port: SearchPort,
    private readonly notes_port: NotesPort,
    private readonly vault_store: VaultStore,
    private readonly tag_port: TagPort,
    private readonly bases_port: BasesPort,
    private readonly include_linked_sources: () => boolean,
  ) {}

  async check_readiness(): Promise<RagReadiness> {
    const vault = this.vault_store.vault;
    if (!vault) return { state: "checking" };
    try {
      const status = await this.search_port.get_embedding_status(vault.id);
      return derive_rag_readiness(status);
    } catch (err) {
      const reason = error_message(err);
      log.warn("RAG embedding status check failed", { error: reason });
      return { state: "unavailable", reason };
    }
  }

  async retrieve(request: RetrievalRequest): Promise<RetrievalOutcome> {
    const vault = this.vault_store.vault;
    if (!vault) return { status: "no_vault" };

    const analysis = analyze_query(request.query, Date.now());
    const retrieval_query =
      analysis.topic !== "" ? analysis.topic : request.query;

    const { pinned, unresolved } = await this.resolve_pinned(
      vault.id,
      request.pinned_titles,
    );
    const pinned_paths = new Set(pinned.map((hit) => hit.note_path));

    let scope_filter: ScopeFilter | null;
    try {
      scope_filter = await this.resolve_scope_filter(vault.id, request.scope);
    } catch (err) {
      if (err instanceof RagScopeError) {
        return { status: "scope_failed", scope_label: err.label };
      }
      throw err;
    }

    // An active scope that resolved to neither an explicit path nor a prefix
    // (e.g. a tag and a note scope with no note in common) can never match —
    // sending it to search would be indistinguishable from no scope at all,
    // since an empty filter is what "unscoped" also looks like on the wire.
    const empty_scope =
      this.scope_is_active(request.scope) &&
      scope_filter &&
      scope_filter.paths.length === 0 &&
      scope_filter.prefixes.length === 0;
    if (empty_scope && pinned.length === 0) {
      return { status: "scope_filtered", ...name_unread(unresolved) };
    }

    const retrieve_limit = request.limit ?? DEFAULT_RETRIEVE_LIMIT;
    const { date_range } = analysis;
    const search_dates = (range: DateRange | null) =>
      this.search(
        vault.id,
        retrieval_query,
        range,
        retrieve_limit,
        scope_filter,
      );
    let found: WindowSearchResult;
    try {
      if (empty_scope) {
        found = { hits: [] };
      } else if (date_range === null) {
        found = await search_dates(null);
      } else {
        found = await this.search_window(
          search_dates,
          date_range,
          analysis.topic === ""
            ? () =>
                this.list_window(
                  vault.id,
                  date_range,
                  retrieve_limit,
                  scope_filter,
                )
            : null,
        );
      }
    } catch (err) {
      log.warn("RAG retrieval failed", { error: error_message(err) });
      return { status: "search_failed" };
    }

    const { keyword_only, window } = found;
    const unscoped_hit_count = found.hits.length;
    let hits = this.apply_scope(found.hits, scope_filter);
    hits = hits.filter((hit) => !pinned_paths.has(hit.note_path));

    if (hits.length === 0 && pinned.length === 0) {
      if (this.scope_is_active(request.scope) && unscoped_hit_count > 0) {
        return { status: "scope_filtered", ...name_unread(unresolved) };
      }
      return { status: "empty", ...name_unread(unresolved), keyword_only };
    }

    const ranked = boost_cited_notes(hits, request.boost_paths);
    const [pinned_notes, retrieved_notes] = await Promise.all([
      this.read_notes(vault.id, pinned, (_hit, rank) => pinned_block_id(rank)),
      this.read_notes(
        vault.id,
        take_top(ranked, retrieve_limit),
        retrieved_block_id,
      ),
    ]);

    return {
      status: "hits",
      pinned: pinned_notes,
      retrieved: retrieved_notes,
      ...name_unread([
        ...unresolved,
        ...titles_without_text(pinned, pinned_notes),
      ]),
      ...(date_range && window
        ? { date_window: { ...date_range, ...window } }
        : {}),
      keyword_only,
    };
  }

  private async resolve_pinned(
    vault_id: VaultId,
    titles: string[],
  ): Promise<{ pinned: RetrievalHit[]; unresolved: string[] }> {
    const resolved = await Promise.all(
      titles.map(async (name): Promise<RetrievalHit | null> => {
        try {
          const suggestions = await this.search_port.suggest_wiki_links(
            vault_id,
            name,
            MENTION_CANDIDATE_LIMIT,
          );
          const note = find_mentioned_note(
            name,
            suggestions.flatMap((s) => (s.kind === "existing" ? s.note : [])),
          );
          if (!note) return null;
          return {
            note_path: note.path,
            note_id: note.id,
            title: note.title,
            score: 0,
            source: "both",
            matched_lines: [],
          };
        } catch (err) {
          log.warn("RAG mention resolution failed", {
            mention: name,
            error: error_message(err),
          });
          return null;
        }
      }),
    );

    const seen = new Set<string>();
    const pinned: RetrievalHit[] = [];
    for (const hit of resolved) {
      if (!hit || seen.has(hit.note_path)) continue;
      seen.add(hit.note_path);
      pinned.push(hit);
    }
    return {
      pinned,
      unresolved: titles.filter((_, index) => !resolved[index]),
    };
  }

  private scope_is_active(scope: RetrievalScope | undefined): boolean {
    if (!scope) return false;
    return (
      (scope.folders?.length ?? 0) +
        (scope.tags?.length ?? 0) +
        (scope.bases?.length ?? 0) +
        (scope.notes?.length ?? 0) >
      0
    );
  }

  // The window is removed only after each search that can fill it. The section
  // search waits for a model that loads, also for a new load after a failure, so a
  // second try can have the model that the first one did not. A question with no topic has no words to match: the
  // window itself is the answer.
  private async search_window(
    search_dates: (range: DateRange | null) => Promise<SearchResult>,
    date_range: DateRange,
    list_window: (() => Promise<RetrievalHit[]>) | null,
  ): Promise<WindowSearchResult> {
    let found = await search_dates(date_range);
    if (
      found.hits.length === 0 &&
      (found.keyword_only === "model_loading" ||
        found.keyword_only === "model_failed")
    ) {
      found = await search_dates(date_range);
    }

    if (list_window && (found.hits.length === 0 || found.keyword_only)) {
      found = { hits: await list_window() };
    }

    const keyword_only = found.keyword_only !== undefined;
    if (found.hits.length > 0) {
      return { ...found, window: { applied: true, keyword_only } };
    }
    return {
      ...(await search_dates(null)),
      window: { applied: false, keyword_only },
    };
  }

  private async list_window(
    vault_id: VaultId,
    date_range: DateRange,
    limit: number,
    scope: ScopeFilter | null,
  ): Promise<RetrievalHit[]> {
    const include_linked = this.include_linked_sources();
    const filters: BaseFilter[] = [
      {
        property: "modified",
        operator: "gte",
        value: String(date_range.start_ms),
      },
      {
        property: "modified",
        operator: "lt",
        value: String(date_range.end_ms),
      },
      { property: "word_count", operator: "gt", value: "0" },
    ];
    if (!include_linked) {
      filters.push({
        property: "path",
        operator: "not_contains",
        value: "@linked/",
      });
    }
    const { rows } = await this.bases_port.query(vault_id, {
      filters,
      sort: [{ property: "modified", descending: true }],
      limit: scope ? SCOPED_LISTING_LIMIT : limit,
      offset: 0,
    });
    const listed = rows.map((row, rank) => listed_to_hit(row.note, rank));
    return this.apply_scope(listed, scope).slice(0, limit);
  }

  private async search(
    vault_id: VaultId,
    query: string,
    date_range: DateRange | null,
    limit: number,
    scope: ScopeFilter | null,
  ): Promise<SearchResult> {
    const include_linked = this.include_linked_sources();
    const [{ hits: notes, keyword_only }, blocks] = await Promise.all([
      this.search_port.hybrid_search(
        vault_id,
        { raw: query, text: query, scope: "all" },
        limit,
        date_range,
        include_linked,
        scope,
        true,
      ),
      this.search_port
        .search_blocks(
          vault_id,
          query,
          limit,
          date_range,
          scope,
          include_linked,
        )
        .catch((err) => {
          log.warn("RAG block retrieval failed; using whole-note context", {
            error: error_message(err),
          });
          return [] as BlockSectionHit[];
        }),
    ]);

    // Sections match by vector only, so one of them means the model took part
    // even when it was not ready for the note leg.
    return {
      hits: fuse_block_ranking(notes.map(note_to_hit), blocks),
      keyword_only: blocks.length > 0 ? undefined : (keyword_only ?? undefined),
    };
  }

  // Resolves notes/tags/bases to explicit paths, ANDing them together as
  // `apply_scope` used to by narrowing sequentially. Folders have no such
  // enumeration (only a prefix), so they either gate the resolved path set
  // client-side (when one exists) or, alone, become `prefixes` for the server
  // to match — the reason this returns a single flat filter instead of the
  // four separate lists `RetrievalScope` carries.
  private async resolve_scope_filter(
    vault_id: VaultId,
    scope: RetrievalScope | undefined,
  ): Promise<ScopeFilter | null> {
    if (!this.scope_is_active(scope)) return null;

    const notes = scope?.notes ?? [];
    let candidate: Set<string> | null =
      notes.length > 0 ? new Set(notes) : null;

    candidate = await this.intersect_candidate(
      candidate,
      scope?.tags ?? [],
      (tag) => this.tag_port.get_notes_for_tag_prefix(vault_id, tag),
      "tag",
    );
    candidate = await this.intersect_candidate(
      candidate,
      scope?.bases ?? [],
      async (path) => {
        const view = await this.bases_port.load_view(vault_id, path);
        const result = await this.bases_port.query(vault_id, {
          ...view.query,
          limit: 10000,
          offset: 0,
        });
        return result.rows.map((row) => row.note.path);
      },
      "base",
    );

    const folders = scope?.folders ?? [];
    if (candidate) {
      const paths =
        folders.length > 0
          ? [...candidate].filter((path) =>
              folders.some((folder) => path.startsWith(folder)),
            )
          : [...candidate];
      return { paths, prefixes: [] };
    }
    return { paths: [], prefixes: folders };
  }

  private async intersect_candidate(
    candidate: Set<string> | null,
    values: string[],
    resolve: (value: string) => Promise<string[]>,
    label: string,
  ): Promise<Set<string> | null> {
    if (values.length === 0) return candidate;
    try {
      const sets = await Promise.all(values.map(resolve));
      const resolved = new Set<string>(sets.flat());
      if (candidate === null) return resolved;
      return new Set([...candidate].filter((path) => resolved.has(path)));
    } catch (err) {
      log.warn(`RAG ${label} scope filter failed`, {
        error: error_message(err),
      });
      throw new RagScopeError(label);
    }
  }

  // A cheap assert-filter: the server already applied `scope`, this just
  // re-checks the same predicate in-process at no extra IO cost, as a guard
  // against a wiring bug rather than as the primary enforcement mechanism.
  private apply_scope(
    hits: RetrievalHit[],
    scope: ScopeFilter | null,
  ): RetrievalHit[] {
    if (!scope || (scope.paths.length === 0 && scope.prefixes.length === 0)) {
      return hits;
    }
    const allowed = new Set(scope.paths);
    return hits.filter(
      (hit) =>
        allowed.has(hit.note_path) ||
        scope.prefixes.some((prefix) => hit.note_path.startsWith(prefix)),
    );
  }

  private async read_hit_markdown(
    vault_id: VaultId,
    hit: RetrievalHit,
  ): Promise<string | null> {
    if (!is_markdown_file(hit.note_path)) {
      const body = await this.search_port.get_indexed_body(
        vault_id,
        hit.note_path,
      );
      return body?.trim() ? body : null;
    }
    const doc = await this.notes_port.read_note(vault_id, hit.note_id);
    return doc.markdown;
  }

  // A note that cannot be read is dropped here: the read is an index-facing
  // concern. Whether a *slice* of it is worth spending is the assembler's call.
  private async read_notes(
    vault_id: VaultId,
    hits: RetrievalHit[],
    id_for: (hit: RetrievalHit, rank: number) => string,
  ): Promise<RetrievedNote[]> {
    const notes = await Promise.all(
      hits.map(async (hit, rank): Promise<RetrievedNote | null> => {
        try {
          const markdown = await this.read_hit_markdown(vault_id, hit);
          if (markdown == null) return null;
          return {
            id: id_for(hit, rank),
            note_path: hit.note_path,
            title: hit.title,
            markdown,
            score: hit.score,
            source_tag: hit.source,
            sections: hit.sections ?? [],
            matched_lines: hit.matched_lines,
          };
        } catch (err) {
          log.warn("Failed to read retrieved note", {
            path: hit.note_path,
            error: error_message(err),
          });
          return null;
        }
      }),
    );
    return notes.filter((note): note is RetrievedNote => note !== null);
  }
}
