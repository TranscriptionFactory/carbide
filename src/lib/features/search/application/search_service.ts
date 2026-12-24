import type {
  SearchPort,
  WorkspaceIndexPort,
} from "$lib/features/search/ports";
import type { VaultStore } from "$lib/features/vault";
import type { OpStore } from "$lib/app";
import type { CommandDefinition } from "$lib/features/search/types/command_palette";
import type { CommandContext } from "$lib/features/search/types/command_context";
import type {
  InFileMatch,
  OmnibarItem,
  PlannedLinkSuggestion,
  SearchQuery,
  WikiSuggestion,
} from "$lib/shared/types/search";
import type {
  SearchNotesResult,
  WikiSuggestionsResult,
  OmnibarSearchResult,
  CrossVaultSearchResult,
  CrossVaultSearchGroup,
  SearchPipelineResult,
} from "$lib/features/search/types/search_service_result";
import { parse_search_query } from "$lib/features/search/domain/search_query_parser";
import { build_tag_items } from "$lib/features/search/domain/omnibar_prefix_items";
import { search_within_text } from "$lib/features/search/domain/search_within_text";
import { dedupe_commands_by_id } from "$lib/features/search/domain/omnibar_view";
import {
  COMMANDS_REGISTRY,
  sidebar_view_commands,
} from "$lib/features/search/domain/search_commands";
import {
  search_settings_catalog,
  setting_location,
} from "$lib/features/settings";
import { error_message } from "$lib/shared/utils/error_message";
import { create_logger } from "$lib/shared/utils/logger";
import { fuzzy_score_fields } from "$lib/shared/utils/fuzzy_score";
import type { Vault } from "$lib/shared/types/vault";
import type { VaultId } from "$lib/shared/types/ids";
import type { CachedHeading } from "$lib/features/metadata";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import { note_name_from_path } from "$lib/shared/utils/path";
import { is_linked_note_path } from "$lib/shared/types/note";
import type { PluginStore } from "$lib/features/plugin";
import {
  parse_query,
  solve_query,
  type QueryBackends,
} from "$lib/features/query";
import type { TagPort } from "$lib/features/tags";
import type { BasesPort } from "$lib/features/bases";
import {
  rank_notes,
  type AccessHistory,
} from "$lib/features/search/domain/omnibar_ranking";

import {
  is_session_query,
  resolve_session_link,
  session_query_term,
  type SessionLinkTarget,
} from "$lib/features/assistant";

const log = create_logger("search_service");
const WIKI_SUGGEST_LIMIT = 15;
const WIKI_SUGGEST_EXISTING_RESERVE = 10;
const WIKI_SUGGEST_PLANNED_RESERVE = 5;
const LIVE_FIND_TIMEOUT_MS = 100;
const LIVE_FIND_LIMIT = 8;
const BLENDED_COMMAND_LIMIT = 3;

const STRUCTURED_FORM_PREFIX = /^(?:notes?|sections?)\s/i;
const STRUCTURED_VALUE_SYNTAX =
  /(?:#\w|\/[^/]*\/|\[\[[^\]]*\]\]|"[^"]*"|(?:^|\s)[\w.][\w.-]*\s*(?:!=|>=|<=|=|>|<)(?:\s|$))/;
const STRUCTURED_LINKED_FROM = /(?:^|\s)linked\s+from\s/i;

export function looks_structured(query: string): boolean {
  return (
    STRUCTURED_FORM_PREFIX.test(query) ||
    STRUCTURED_VALUE_SYNTAX.test(query) ||
    STRUCTURED_LINKED_FROM.test(query)
  );
}

function folder_prefix(folder_path: string): string {
  return folder_path.endsWith("/") ? folder_path : `${folder_path}/`;
}

type CrossVaultSettledSearch = PromiseSettledResult<
  Awaited<ReturnType<SearchPort["search_notes"]>>
>;

type CrossVaultAggregation = {
  groups: CrossVaultSearchGroup[];
  first_error: string | null;
};

function score_command(query: string, command: CommandDefinition): number {
  const fields = [command.label, ...command.keywords, command.description];
  if (command.id.includes(":")) fields.push("plugin");
  return fuzzy_score_fields(query, fields);
}

function merge_wiki_suggestions(input: {
  existing_suggestions: WikiSuggestion[];
  planned_targets: PlannedLinkSuggestion[];
}): WikiSuggestion[] {
  const existing = input.existing_suggestions.filter(
    (item): item is Extract<WikiSuggestion, { kind: "existing" }> =>
      item.kind === "existing",
  );
  const existing_paths = new Set(
    existing.map((item) => String(item.note.path).toLowerCase()),
  );

  const planned = [...input.planned_targets]
    .sort((left, right) => {
      if (right.ref_count !== left.ref_count) {
        return right.ref_count - left.ref_count;
      }
      return left.target_path.localeCompare(right.target_path);
    })
    .filter((item) => !existing_paths.has(item.target_path.toLowerCase()))
    .map((item) => ({
      kind: "planned" as const,
      target_path: item.target_path,
      ref_count: item.ref_count,
      score: item.ref_count,
    }));

  if (existing.length === 0) {
    return planned.slice(0, WIKI_SUGGEST_LIMIT);
  }
  if (planned.length === 0) {
    return existing.slice(0, WIKI_SUGGEST_LIMIT);
  }

  const existing_reserved = Math.min(
    existing.length,
    WIKI_SUGGEST_EXISTING_RESERVE,
  );
  const planned_reserved = Math.min(
    planned.length,
    WIKI_SUGGEST_PLANNED_RESERVE,
  );

  let merged: WikiSuggestion[] = [
    ...existing.slice(0, existing_reserved),
    ...planned.slice(0, planned_reserved),
  ];
  let remaining = WIKI_SUGGEST_LIMIT - merged.length;

  if (remaining > 0) {
    const existing_extra = existing.slice(
      existing_reserved,
      existing_reserved + remaining,
    );
    merged = [...merged, ...existing_extra];
    remaining = WIKI_SUGGEST_LIMIT - merged.length;
  }

  if (remaining > 0) {
    const planned_extra = planned.slice(
      planned_reserved,
      planned_reserved + remaining,
    );
    merged = [...merged, ...planned_extra];
  }

  return merged.slice(0, WIKI_SUGGEST_LIMIT);
}

export class SearchService {
  private active_search_revision = 0;
  private active_wiki_suggest_revision = 0;
  private active_cross_vault_search_revision = 0;

  constructor(
    private readonly search_port: SearchPort,
    private readonly vault_store: VaultStore,
    private readonly op_store: OpStore,
    private readonly now_ms: () => number,
    private readonly is_command_enabled: (
      command: CommandDefinition,
    ) => boolean = () => true,
    private readonly index_port?: WorkspaceIndexPort,
    private readonly plugin_store?: PluginStore,
    private readonly build_context?: () => CommandContext,
    private readonly tags_port?: TagPort,
    private readonly bases_port?: BasesPort,
    private readonly get_access_history?: () => AccessHistory,
    private readonly get_session_links: (
      vault_id: VaultId,
    ) => readonly SessionLinkTarget[] = () => [],
  ) {}

  private get_active_vault_id(): VaultId | null {
    return this.vault_store.vault?.id ?? null;
  }

  private get_query_backends(): QueryBackends | null {
    if (!this.index_port || !this.tags_port || !this.bases_port) return null;
    return {
      search: this.search_port,
      index: this.index_port,
      tags: this.tags_port,
      bases: this.bases_port,
    };
  }

  private start_operation(operation_key: string): void {
    this.op_store.start(operation_key, this.now_ms());
  }

  private succeed_operation(operation_key: string): void {
    this.op_store.succeed(operation_key);
  }

  private fail_operation(
    operation_key: string,
    log_message: string,
    error: unknown,
  ): string {
    const message = error_message(error);
    log.error(log_message, { error: message });
    this.op_store.fail(operation_key, message);
    return message;
  }

  private is_search_stale(revision: number): boolean {
    return revision !== this.active_search_revision;
  }

  private is_wiki_suggest_stale(revision: number): boolean {
    return revision !== this.active_wiki_suggest_revision;
  }

  private list_searchable_vaults(): Vault[] {
    const ordered_vaults: Vault[] = [];
    const seen_ids = new Set<string>();

    for (const vault of this.vault_store.recent_vaults) {
      if (vault.is_available === false) {
        continue;
      }
      const key = String(vault.id);
      if (seen_ids.has(key)) {
        continue;
      }
      seen_ids.add(key);
      ordered_vaults.push(vault);
    }

    const active_vault = this.vault_store.vault;
    if (active_vault && active_vault.is_available !== false) {
      const key = String(active_vault.id);
      if (!seen_ids.has(key)) {
        ordered_vaults.unshift(active_vault);
      }
    }

    return ordered_vaults;
  }

  async search_notes(
    query: string,
    include_linked = true,
    folder_scope?: string | null,
  ): Promise<SearchNotesResult> {
    const trimmed = query.trim();
    if (!trimmed) {
      this.op_store.reset("search.notes");
      return { status: "empty", results: [] };
    }

    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      this.op_store.reset("search.notes");
      return { status: "skipped", results: [] };
    }

    const revision = ++this.active_search_revision;
    this.start_operation("search.notes");

    try {
      const search_notes = folder_scope
        ? this.folder_note_search(folder_scope)
        : this.search_port.search_notes.bind(this.search_port);
      const results = await search_notes(
        vault_id,
        parse_search_query(query),
        20,
        include_linked,
      );
      if (this.is_search_stale(revision)) {
        return { status: "stale", results: [] };
      }

      this.succeed_operation("search.notes");
      return { status: "success", results };
    } catch (error) {
      if (this.is_search_stale(revision)) {
        return { status: "stale", results: [] };
      }

      const message = this.fail_operation(
        "search.notes",
        "Search failed",
        error,
      );
      return { status: "failed", error: message, results: [] };
    }
  }

  resolve_session_link(target: string): SessionLinkTarget | null {
    const vault_id = this.get_active_vault_id();
    return vault_id
      ? resolve_session_link(target, this.get_session_links(vault_id))
      : null;
  }

  async suggest_wiki_links(query: string): Promise<WikiSuggestionsResult> {
    const revision = ++this.active_wiki_suggest_revision;
    const trimmed = query.trim();
    if (!trimmed) return { status: "empty", results: [] };

    const vault_id = this.get_active_vault_id();
    if (!vault_id) return { status: "skipped", results: [] };

    if (is_session_query(trimmed)) {
      const term = session_query_term(trimmed).toLowerCase();
      const results = this.get_session_links(vault_id)
        .filter(
          (session) =>
            session.title.toLowerCase().includes(term) ||
            session.id.toLowerCase().includes(term),
        )
        .slice(0, WIKI_SUGGEST_LIMIT)
        .map((session) => ({
          kind: "session" as const,
          id: session.id,
          title: session.title,
        }));
      return { status: "success", results };
    }

    try {
      const [existing_suggestions, planned_targets] = await Promise.all([
        this.search_port.suggest_wiki_links(
          vault_id,
          trimmed,
          WIKI_SUGGEST_LIMIT,
        ),
        this.search_port.suggest_planned_links(
          vault_id,
          trimmed,
          WIKI_SUGGEST_LIMIT,
        ),
      ]);
      if (this.is_wiki_suggest_stale(revision)) {
        return { status: "stale", results: [] };
      }
      const results = merge_wiki_suggestions({
        existing_suggestions,
        planned_targets,
      });
      return { status: "success", results };
    } catch (error) {
      if (this.is_wiki_suggest_stale(revision)) {
        return { status: "stale", results: [] };
      }
      const message = error_message(error);
      log.error("Wiki suggest failed", { error: message });
      return { status: "failed", error: message, results: [] };
    }
  }

  async list_all_note_names(): Promise<string[]> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || !this.index_port) return [];
    const paths = await this.index_port.list_note_paths_by_prefix(vault_id, "");
    return paths.map(note_name_from_path);
  }

  private async search_planned_omnibar_items(
    query: string,
  ): Promise<OmnibarSearchResult> {
    const trimmed = query.trim();
    if (!trimmed) {
      return { domain: "planned", items: [] };
    }

    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      return { domain: "planned", items: [] };
    }

    try {
      const suggestions = await this.search_port.suggest_planned_links(
        vault_id,
        trimmed,
        50,
      );
      const items: OmnibarItem[] = suggestions.map((suggestion) => ({
        kind: "planned_note" as const,
        target_path: suggestion.target_path,
        ref_count: suggestion.ref_count,
        score: suggestion.ref_count,
      }));
      return { domain: "planned", items };
    } catch (error) {
      const message = error_message(error);
      log.error("Planned-note search failed", { error: message });
      return { domain: "planned", items: [], status: "failed" };
    }
  }

  private async search_tag_omnibar_items(
    text: string,
  ): Promise<OmnibarSearchResult> {
    const vault_id = this.get_active_vault_id();
    const backends = this.get_query_backends();
    if (!vault_id || !backends) {
      return { domain: "tags", items: [] };
    }

    try {
      if (!text) {
        const tags = await backends.tags.list_all_tags(vault_id);
        return { domain: "tags", items: build_tag_items(tags) };
      }
      const parse_result = parse_query(`with #${text}`);
      if (!parse_result.ok) {
        return { domain: "tags", items: [] };
      }
      const result = await solve_query(vault_id, parse_result.query, backends);
      const items: OmnibarItem[] = result.items.map((item, i) => ({
        kind: "note" as const,
        note: item.note,
        score: result.items.length - i,
      }));
      return { domain: "tags", items };
    } catch (error) {
      const message = error_message(error);
      log.error("Tag search failed", { error: message });
      return { domain: "tags", items: [], status: "failed" };
    }
  }

  async search_notes_all_vaults(
    query: string,
    include_linked = true,
  ): Promise<CrossVaultSearchResult> {
    const trimmed = query.trim();
    if (!trimmed) {
      this.op_store.reset("search.notes.all_vaults");
      return { status: "empty", groups: [] };
    }

    const searchable_vaults = this.list_searchable_vaults();
    if (searchable_vaults.length === 0) {
      this.op_store.reset("search.notes.all_vaults");
      return { status: "skipped", groups: [] };
    }

    const revision = ++this.active_cross_vault_search_revision;
    this.start_operation("search.notes.all_vaults");

    try {
      const settled = await this.run_cross_vault_search(
        searchable_vaults,
        query,
        include_linked,
      );
      if (this.is_cross_vault_search_stale(revision)) {
        return { status: "stale", groups: [] };
      }

      const { groups, first_error } = this.aggregate_cross_vault_search_results(
        searchable_vaults,
        settled,
      );

      if (groups.length === 0 && first_error) {
        this.op_store.fail("search.notes.all_vaults", first_error);
        return { status: "failed", error: first_error, groups: [] };
      }

      this.succeed_operation("search.notes.all_vaults");
      return { status: "success", groups };
    } catch (error) {
      if (this.is_cross_vault_search_stale(revision)) {
        return { status: "stale", groups: [] };
      }

      const message = this.fail_operation(
        "search.notes.all_vaults",
        "Cross-vault search failed",
        error,
      );
      return { status: "failed", error: message, groups: [] };
    }
  }

  private is_cross_vault_search_stale(revision: number): boolean {
    return revision !== this.active_cross_vault_search_revision;
  }

  private parse_notes_domain_query(query: string) {
    const parsed = parse_search_query(query);
    return {
      ...parsed,
      domain: "notes" as const,
    };
  }

  private async run_cross_vault_search(
    searchable_vaults: Vault[],
    query: string,
    include_linked: boolean,
  ): Promise<CrossVaultSettledSearch[]> {
    const parsed_query = this.parse_notes_domain_query(query);
    return await Promise.allSettled(
      searchable_vaults.map((vault) =>
        this.search_port.search_notes(
          vault.id,
          parsed_query,
          20,
          include_linked,
        ),
      ),
    );
  }

  private aggregate_cross_vault_search_results(
    searchable_vaults: Vault[],
    settled: CrossVaultSettledSearch[],
  ): CrossVaultAggregation {
    const groups: CrossVaultSearchGroup[] = [];
    let first_error: string | null = null;

    for (let index = 0; index < settled.length; index += 1) {
      const result = settled[index];
      const vault = searchable_vaults[index];
      if (!vault || !result) {
        continue;
      }

      if (result.status === "rejected") {
        const message = error_message(result.reason);
        if (!first_error) {
          first_error = message;
        }
        log.error("Cross-vault search failed", {
          vault_name: vault.name,
          error: message,
        });
        continue;
      }

      if (result.value.length === 0) {
        continue;
      }

      groups.push({
        vault_id: vault.id,
        vault_name: vault.name,
        vault_path: vault.path,
        vault_note_count: vault.note_count ?? null,
        vault_last_opened_at: vault.last_opened_at ?? null,
        vault_is_available: vault.is_available !== false,
        results: result.value,
      });
    }

    return {
      groups,
      first_error,
    };
  }

  search_commands(query: string): OmnibarItem[] {
    const static_commands = COMMANDS_REGISTRY;
    const view_commands = sidebar_view_commands(
      this.plugin_store?.sidebar_views ?? [],
    );
    const dynamic_commands = this.plugin_store?.commands ?? [];
    const all_commands = dedupe_commands_by_id([
      ...static_commands,
      ...view_commands,
      ...dynamic_commands,
    ]);

    const available_commands = all_commands.filter((command) => {
      if (!this.is_command_enabled(command)) {
        return false;
      }
      if (command.when && this.build_context) {
        const context = this.build_context();
        return command.when(context);
      }
      return true;
    });
    const q = query.trim();
    if (!q) {
      return available_commands.map((command) => ({
        kind: "command" as const,
        command,
        score: 0,
      }));
    }

    return available_commands
      .map((command) => ({
        kind: "command" as const,
        command,
        score: score_command(q, command),
      }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score);
  }

  search_settings(query: string): OmnibarItem[] {
    return search_settings_catalog(query).map(({ setting, score }) => ({
      kind: "setting" as const,
      setting: {
        key: setting.id,
        label: setting.label,
        description: setting.description,
        category: setting_location(setting),
        keywords: setting.keywords,
      },
      score,
    }));
  }

  search_within_file(text: string, query: string): InFileMatch[] {
    return search_within_text(text, query);
  }

  async list_folder_note_paths(
    vault_id: VaultId,
    folder_path: string,
  ): Promise<Set<string> | null> {
    if (!this.index_port) return null;
    const paths = await this.index_port.list_note_paths_by_prefix(
      vault_id,
      folder_prefix(folder_path),
    );
    return new Set(paths);
  }

  async filter_hits_to_folder<T extends { note: { path: string } }>(
    hits: T[],
    vault_id: VaultId,
    folder_path: string,
  ): Promise<T[]> {
    const allowed = await this.list_folder_note_paths(vault_id, folder_path);
    if (!allowed) return hits;
    return hits.filter((hit) => allowed.has(hit.note.path));
  }

  // `path_filter` matches any folder that contains the text, so it only narrows
  // the ranking. The request grows until the folder fills the limit or the
  // backend has no more hits.
  private folder_note_search(folder_path: string): SearchPort["search_notes"] {
    return async (vault_id, query, limit = 20, include_linked = true) => {
      const allowed = await this.list_folder_note_paths(vault_id, folder_path);
      const narrowed =
        query.text.trim() && !query.path_filter
          ? { ...query, path_filter: folder_prefix(folder_path) }
          : query;
      for (let requested = limit; ; requested *= 4) {
        const hits = await this.search_port.search_notes(
          vault_id,
          narrowed,
          requested,
          include_linked,
        );
        const in_folder = allowed
          ? hits.filter((hit) => allowed.has(hit.note.path))
          : hits;
        if (in_folder.length >= limit || hits.length < requested) {
          return in_folder.slice(0, limit);
        }
      }
    };
  }

  private scope_backends_to_folder(
    backends: QueryBackends,
    folder_path: string,
  ): QueryBackends {
    const prefix = folder_prefix(folder_path);
    return {
      ...backends,
      search: {
        ...backends.search,
        search_notes: this.folder_note_search(folder_path),
        query_sections: (vault_id, filter) => {
          const { path_prefix = prefix } = filter;
          return backends.search.query_sections(vault_id, {
            ...filter,
            path_prefix: prefix.startsWith(path_prefix) ? prefix : path_prefix,
          });
        },
      },
    };
  }

  async run_search_pipeline(
    vault_id: VaultId,
    query: string,
    options?: {
      limit?: number;
      include_linked?: boolean;
      folder_scope?: string | null | undefined;
    },
  ): Promise<SearchPipelineResult> {
    const parsed = parse_search_query(query);
    const { hits } = await this.search_port.hybrid_search(
      vault_id,
      parsed,
      options?.limit ?? 20,
      null,
      options?.include_linked ?? true,
      ...(options?.folder_scope
        ? [{ paths: [], prefixes: [folder_prefix(options.folder_scope)] }]
        : []),
    );
    return { hits };
  }

  async search_omnibar(
    raw_query: string,
    semantic_enabled = DEFAULT_EDITOR_SETTINGS.semantic_omnibar_enabled,
    include_linked = true,
    folder_scope?: string | null,
  ): Promise<OmnibarSearchResult> {
    const parsed = parse_search_query(raw_query);

    if (parsed.domain === "commands") {
      const items = [
        ...this.search_commands(parsed.text),
        ...this.search_settings(parsed.text),
      ];
      return { domain: "commands", items };
    }

    if (parsed.domain === "planned") {
      return this.search_planned_omnibar_items(parsed.text);
    }

    if (parsed.domain === "tags") {
      return this.search_tag_omnibar_items(parsed.text);
    }

    const vault_id = this.get_active_vault_id();

    if (vault_id !== null && looks_structured(raw_query)) {
      const backends = this.get_query_backends();
      if (backends) {
        const parse_result = parse_query(raw_query);
        if (parse_result.ok) {
          try {
            const result = await solve_query(
              vault_id,
              parse_result.query,
              folder_scope
                ? this.scope_backends_to_folder(backends, folder_scope)
                : backends,
            );
            // The DSL composes tag, base, index and full-text resolvers, so the
            // only place every backend's linked sources meet is the solved set.
            // Filtering here rather than per resolver keeps the setting from
            // holding for `photosynthesis` but lapsing for `tag:paper
            // photosynthesis` in the same dropdown.
            const solved = include_linked
              ? result.items
              : result.items.filter(
                  (item) => !is_linked_note_path(item.note.path),
                );
            const folder_scoped = folder_scope
              ? await this.filter_hits_to_folder(solved, vault_id, folder_scope)
              : solved;
            const items: OmnibarItem[] = folder_scoped.map((item, i) => ({
              kind: "note" as const,
              note: item.note,
              score: folder_scoped.length - i,
            }));
            return {
              domain: "notes",
              items: this.rank_note_items(items, raw_query),
            };
          } catch (error) {
            log.warn("Structured query failed, falling back to hybrid", {
              error: error_message(error),
            });
          }
        }
      }
    }

    if (
      semantic_enabled &&
      parsed.scope === "all" &&
      parsed.text &&
      vault_id !== null
    ) {
      try {
        const { hits } = await this.run_search_pipeline(vault_id, raw_query, {
          include_linked,
          folder_scope,
        });
        const folder_scoped = folder_scope
          ? await this.filter_hits_to_folder(hits, vault_id, folder_scope)
          : hits;
        const items: OmnibarItem[] = folder_scoped.map((hit) => ({
          kind: "note" as const,
          note: hit.note,
          score: hit.score,
          snippet: hit.snippet,
          snippet_page: hit.snippet_page,
          line: hit.line,
          source: hit.source,
        }));
        return {
          domain: "notes",
          items: this.blend_top_commands(
            this.rank_note_items(items, parsed.text),
            parsed,
          ),
        };
      } catch (error) {
        log.warn("Hybrid search unavailable, falling back to FTS", {
          error: error_message(error),
        });
      }
    }

    const result = await this.search_notes(
      raw_query,
      include_linked,
      folder_scope,
    );
    const fts_items: OmnibarItem[] = result.results.map((r) => ({
      kind: "note" as const,
      note: r.note,
      score: r.score,
      snippet: r.snippet,
      snippet_page: r.snippet_page,
      line: r.line,
    }));
    return {
      domain: "notes",
      items: this.blend_top_commands(
        this.rank_note_items(fts_items, parsed.text),
        parsed,
      ),
      status: result.status,
    };
  }

  private blend_top_commands(
    items: OmnibarItem[],
    parsed: SearchQuery,
  ): OmnibarItem[] {
    if (parsed.scope !== "all" || parsed.path_filter || !parsed.text.trim()) {
      return items;
    }
    const commands = this.search_commands(parsed.text).slice(
      0,
      BLENDED_COMMAND_LIMIT,
    );
    if (commands.length === 0) return items;
    return [...items, ...commands];
  }

  private rank_note_items(items: OmnibarItem[], query: string): OmnibarItem[] {
    const trimmed = query.trim();
    if (trimmed === "" || items.length === 0) return items;

    const note_items = items.filter(
      (item): item is Extract<OmnibarItem, { kind: "note" }> =>
        item.kind === "note",
    );
    if (note_items.length === 0) return items;

    // The backend returns hits already ordered by relevance (BM25 for FTS,
    // fused score for hybrid), best first. Encode that ordering as a normalized
    // relevance in [0, 1] from each item's position so the omnibar re-rank
    // keeps the backend's relevance order within a match-kind bucket instead of
    // discarding it. Position is used rather than the raw score because FTS and
    // hybrid scores have different signs and scales.
    const last = note_items.length - 1;
    const with_relevance = note_items.map((item, index) => ({
      ...item,
      relevance: last > 0 ? (last - index) / last : 1,
    }));

    const ranked = rank_notes(with_relevance, {
      query: trimmed,
      now_ms: this.now_ms(),
      access_history: this.get_access_history?.(),
    });

    return ranked.map(
      ({ ranked: _ranked, relevance: _relevance, ...rest }) => ({
        ...rest,
        score: _ranked.total,
      }),
    );
  }

  reset_search_notes_operation() {
    this.op_store.reset("search.notes");
    this.op_store.reset("search.notes.all_vaults");
  }

  private strip_internal_target(raw_target: string): string | null {
    const trimmed = raw_target.trim();
    if (trimmed === "") {
      return null;
    }

    let path = trimmed;
    const hash = path.indexOf("#");
    if (hash >= 0) {
      path = path.slice(0, hash);
    }
    const query = path.indexOf("?");
    if (query >= 0) {
      path = path.slice(0, query);
    }

    const normalized = path.trim().replace(/^\/+/, "");
    return normalized === "" ? null : normalized;
  }

  private build_exact_lookup_candidates(candidate: string): string[] {
    const normalized = this.strip_internal_target(candidate);
    if (!normalized) {
      return [];
    }

    const md_path = normalized.endsWith(".md")
      ? normalized
      : `${normalized}.md`;
    const folder_note = `${md_path.slice(0, -3)}/${note_name_from_path(md_path)}.md`;

    return [...new Set([md_path, folder_note])];
  }

  private async resolve_indexed_note_path(
    candidate: string,
  ): Promise<string | null> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || !this.index_port) {
      return null;
    }

    for (const prefix of this.build_exact_lookup_candidates(candidate)) {
      const paths = await this.index_port.list_note_paths_by_prefix(
        vault_id,
        prefix,
      );
      const exact = paths.find((path) => path === prefix);
      if (exact) {
        return exact;
      }
      const match = paths.find(
        (path) => path.toLowerCase() === prefix.toLowerCase(),
      );
      if (match) {
        return match;
      }
    }

    return await this.live_find_note_path(vault_id, candidate);
  }

  private async live_find_note_path(
    vault_id: VaultId,
    candidate: string,
  ): Promise<string | null> {
    if (!this.index_port) return null;
    const normalized = this.strip_internal_target(candidate);
    if (!normalized) return null;
    const basename = note_name_from_path(
      normalized.endsWith(".md") ? normalized : `${normalized}.md`,
    );
    if (!basename) return null;

    const targets = this.build_exact_lookup_candidates(candidate).map((p) =>
      p.toLowerCase(),
    );

    try {
      const paths = await this.with_timeout(
        this.index_port.find_notes_by_name(vault_id, basename, LIVE_FIND_LIMIT),
        LIVE_FIND_TIMEOUT_MS,
      );
      const exact = paths.find((path) => targets.includes(path.toLowerCase()));
      if (exact) return exact;
      const by_basename = paths.find(
        (path) =>
          note_name_from_path(path).toLowerCase() === basename.toLowerCase(),
      );
      return by_basename ?? null;
    } catch (error) {
      log.warn("Live find timed out or failed; index may be stale", {
        candidate,
        error: error_message(error),
      });
      return null;
    }
  }

  private async with_timeout<T>(
    promise: Promise<T>,
    timeout_ms: number,
  ): Promise<T> {
    return await new Promise<T>((resolve, reject) => {
      const timer = setTimeout(
        () => reject(new Error("live_find_timeout")),
        timeout_ms,
      );
      promise.then(
        (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        (err) => {
          clearTimeout(timer);
          reject(err);
        },
      );
    });
  }

  async resolve_note_link(
    source_path: string,
    raw_target: string,
  ): Promise<string | null> {
    const resolved = await this.search_port.resolve_note_link(
      source_path,
      raw_target,
    );
    return (await this.resolve_indexed_note_path(resolved ?? "")) ?? resolved;
  }

  async resolve_wiki_link(
    source_path: string,
    raw_target: string,
  ): Promise<string | null> {
    const resolved = await this.search_port.resolve_wiki_link(
      source_path,
      raw_target,
    );
    return (
      (await this.resolve_indexed_note_path(raw_target)) ??
      (await this.resolve_indexed_note_path(resolved ?? "")) ??
      resolved
    );
  }

  async get_note_headings(
    vault_id: VaultId,
    note_path: string,
  ): Promise<CachedHeading[]> {
    try {
      const cache = await this.search_port.get_file_cache(vault_id, note_path);
      return cache.headings;
    } catch {
      return [];
    }
  }

  async search_headings_matching(
    query: string,
    limit = 20,
  ): Promise<import("$lib/features/search/ports").HeadingMatch[]> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return [];
    const trimmed = query.trim();
    if (trimmed === "") return [];
    try {
      return await this.search_port.search_headings(vault_id, trimmed, limit);
    } catch (error) {
      log.warn("search_headings failed", { error: error_message(error) });
      return [];
    }
  }

  async update_embeddings(): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || !this.index_port) return;
    await this.index_port.embed_sync(vault_id);
  }

  async rebuild_all_embeddings(): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    await this.search_port.rebuild_embeddings(vault_id);
  }
}
