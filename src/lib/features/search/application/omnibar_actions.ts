import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import type {
  OmnibarItem,
  OmnibarScope,
  OmnibarFileTypeFilter,
  OmnibarKindFilter,
  OmnibarSortMode,
} from "$lib/shared/types/search";
import {
  apply_file_type_filters,
  apply_kind_filters,
  sort_omnibar_items,
} from "$lib/features/search/domain/omnibar_view";
import type { CommandId } from "$lib/features/search/types/command_palette";
import {
  COMMANDS_REGISTRY,
  is_sidebar_view_command,
  SIDEBAR_VIEW_COMMAND_PREFIX,
} from "$lib/features/search/domain/search_commands";
import {
  build_heading_items,
  build_line_items,
} from "$lib/features/search/domain/omnibar_prefix_items";
import { build_create_note_items } from "$lib/features/search/domain/omnibar_create_note";
import { looks_structured } from "$lib/features/search/application/search_service";
import { parse_search_query } from "$lib/features/search/domain/search_query_parser";
import type { NotePath, VaultId } from "$lib/shared/types/ids";
import { error_message } from "$lib/shared/utils/error_message";
import { filter_folder_paths } from "$lib/shared/utils/filter_folder_paths";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("omnibar_actions");

export const COMMAND_TO_ACTION_ID: Record<CommandId, string> = {
  save_file_as: ACTION_IDS.file_save_as,
  rename_file: ACTION_IDS.file_request_rename,
  delete_file: ACTION_IDS.file_request_delete,
  duplicate_file: ACTION_IDS.file_duplicate,
  navigate_back: ACTION_IDS.navigation_back,
  navigate_forward: ACTION_IDS.navigation_forward,
  create_new_note: ACTION_IDS.note_create,
  create_new_board: ACTION_IDS.canvas_create_board,
  create_new_canvas: ACTION_IDS.canvas_create,
  change_vault: ACTION_IDS.vault_request_change,
  open_settings: ACTION_IDS.settings_open,
  open_hotkeys: ACTION_IDS.settings_open,
  configure_sidebar: ACTION_IDS.settings_open,
  open_sidebar_switcher: ACTION_IDS.ui_open_sidebar_switcher,
  sync_index: ACTION_IDS.vault_sync_index,
  reindex_vault: ACTION_IDS.vault_reindex,
  show_vault_dashboard: ACTION_IDS.ui_open_vault_dashboard,
  git_version_history: ACTION_IDS.git_open_history,
  git_create_checkpoint: ACTION_IDS.git_open_checkpoint,
  git_init_repo: ACTION_IDS.git_init,
  git_push: ACTION_IDS.git_push,
  git_pull: ACTION_IDS.git_pull,
  git_fetch: ACTION_IDS.git_fetch,
  git_add_remote: ACTION_IDS.git_add_remote,
  ai_assistant: ACTION_IDS.assistant_open_panel,
  assistant_review_proposals: ACTION_IDS.assistant_open_proposals,
  toggle_links_panel: ACTION_IDS.ui_toggle_context_rail,
  toggle_graph_panel: ACTION_IDS.graph_toggle_panel,
  toggle_outline_panel: ACTION_IDS.ui_toggle_outline_panel,
  toggle_tasks_panel: ACTION_IDS.ui_toggle_tasks_panel,
  toggle_metadata_panel: ACTION_IDS.metadata_toggle_panel,
  toggle_bases_panel: ACTION_IDS.bases_toggle_panel,
  quick_capture_task: ACTION_IDS.ui_quick_capture,
  show_tasks_list: ACTION_IDS.ui_show_tasks_list,
  show_tasks_kanban: ACTION_IDS.ui_show_tasks_kanban,
  show_tasks_schedule: ACTION_IDS.ui_show_tasks_schedule,
  check_for_updates: ACTION_IDS.app_check_for_updates,
  export_as_pdf: ACTION_IDS.document_export_pdf,
  export_as_html: ACTION_IDS.document_export_html,
  export_as_epub: ACTION_IDS.document_export_epub,
  terminal_toggle: ACTION_IDS.terminal_toggle,
  terminal_new_session: ACTION_IDS.terminal_new_session,
  open_plugins: ACTION_IDS.ui_open_plugins,
  toggle_zen_mode: ACTION_IDS.ui_toggle_zen_mode,
  toggle_focus_mode: ACTION_IDS.ui_toggle_focus_mode,
  toggle_line_numbers: ACTION_IDS.editor_toggle_line_numbers,
  zoom_in: ACTION_IDS.editor_zoom_in,
  zoom_out: ACTION_IDS.editor_zoom_out,
  zoom_reset: ACTION_IDS.editor_zoom_reset,
  toggle_read_only_mode: ACTION_IDS.editor_toggle_read_only,
  fold_toggle: ACTION_IDS.editor_fold_toggle,
  fold_collapse_all: ACTION_IDS.editor_fold_collapse_all,
  fold_expand_all: ACTION_IDS.editor_fold_expand_all,
  graph_open_vault_graph: ACTION_IDS.graph_open_as_tab,
  query_open: ACTION_IDS.query_open,
  query_toggle_panel: ACTION_IDS.query_toggle_panel,
  iwe_extract_section: ACTION_IDS.iwe_extract_section,
  iwe_extract_all: ACTION_IDS.iwe_extract_all,
  iwe_inline_section: ACTION_IDS.iwe_inline_section,
  iwe_inline_quote: ACTION_IDS.iwe_inline_quote,
  iwe_list_to_sections: ACTION_IDS.iwe_list_to_sections,
  iwe_section_to_list: ACTION_IDS.iwe_section_to_list,
  iwe_sort_list: ACTION_IDS.iwe_sort_list,
  iwe_create_link: ACTION_IDS.iwe_create_link,
  delete_note: ACTION_IDS.note_request_delete,
  undo_delete: ACTION_IDS.note_undo_delete,
  recently_deleted: ACTION_IDS.trash_open,
  move_to_folder: ACTION_IDS.filetree_request_move,
  duplicate_note: ACTION_IDS.file_duplicate,
  copy_as_markdown: ACTION_IDS.note_copy_markdown,
  copy_as_html: ACTION_IDS.note_copy_html,
  rename_note: ACTION_IDS.note_request_rename,
  open_in_split_view: ACTION_IDS.editor_toggle_split_view,
  split_editor: ACTION_IDS.tab_toggle_split,
  toggle_editor_mode: ACTION_IDS.editor_toggle_mode,
  "note.copy_block_link": ACTION_IDS.note_copy_block_link,
  save_file: ACTION_IDS.note_request_save,
  reveal_in_file_tree: ACTION_IDS.filetree_reveal_note,
  collapse_all_folders: ACTION_IDS.folder_collapse_all,
  open_notes: ACTION_IDS.omnibar_open,
  search_all_vaults: ACTION_IDS.omnibar_open_all_vaults,
  quick_switch_vault: ACTION_IDS.vault_open_switcher,
  open_help: ACTION_IDS.help_open,
  new_window: ACTION_IDS.window_open_new,
  toggle_primary_side_bar: ACTION_IDS.ui_toggle_sidebar,
  toggle_panel: ACTION_IDS.ui_toggle_bottom_panel,
  toggle_problems_panel: ACTION_IDS.lint_toggle_problems,
  toggle_lsp_results: ACTION_IDS.lsp_toggle_results,
  show_lsp_info: ACTION_IDS.lsp_show_hover,
  find_in_file: ACTION_IDS.find_in_file_toggle,
  find_next: ACTION_IDS.find_in_file_next,
  find_previous: ACTION_IDS.find_in_file_prev,
  find_and_replace: ACTION_IDS.find_in_file_toggle_replace,
  close_tab: ACTION_IDS.tab_close,
  reopen_closed_tab: ACTION_IDS.tab_reopen_closed,
  next_tab: ACTION_IDS.tab_next,
  previous_tab: ACTION_IDS.tab_prev,
  last_used_tab: ACTION_IDS.tab_go_to_last_used,
  move_tab_left: ACTION_IDS.tab_move_left,
  move_tab_right: ACTION_IDS.tab_move_right,
  inline_ai: ACTION_IDS.ai_open_inline_menu,
  edit_link: ACTION_IDS.editor_edit_link,
  turn_into_code_block: ACTION_IDS.editor_turn_into_code_block,
  duplicate_block: ACTION_IDS.editor_duplicate_block,
  chat_with_vault: ACTION_IDS.rag_open,
  use_dark_theme: ACTION_IDS.theme_commit_color_scheme_preference,
  use_light_theme: ACTION_IDS.theme_commit_color_scheme_preference,
  use_system_theme: ACTION_IDS.theme_commit_color_scheme_preference,
  update_embeddings: ACTION_IDS.vault_update_embeddings,
  open_welcome: ACTION_IDS.welcome_open,
  view_changelog: ACTION_IDS.help_open,
  rebuild_embeddings: ACTION_IDS.vault_rebuild_embeddings,
  open_search_graph: ACTION_IDS.search_graph_open,
  document_toggle_source: ACTION_IDS.document_toggle_source,
  paste_html_as_markdown: ACTION_IDS.note_paste_html_as_markdown,
  open_todays_note: ACTION_IDS.daily_notes_open_today,
  export_vault_graph_as_canvas: ACTION_IDS.canvas_export_vault_graph_as_canvas,
  export_neighborhood_as_canvas:
    ACTION_IDS.canvas_export_neighborhood_as_canvas,
  add_frontmatter: ACTION_IDS.note_add_frontmatter,
  clip_web_page: ACTION_IDS.clip_web_page,
};

const COMMAND_ARGUMENT: Partial<Record<CommandId, string>> = {
  open_hotkeys: "hotkeys",
  configure_sidebar: "sidebar_views",
  view_changelog: "CHANGELOG",
  use_dark_theme: "dark",
  use_light_theme: "light",
  use_system_theme: "system",
};

const OMNIBAR_SEARCH_DEBOUNCE_MS = 150;

type OmnibarSearchRun = {
  revision: number;
  debounce_timer: ReturnType<typeof setTimeout> | null;
  confirm_first_result: boolean;
};

function set_omnibar_state(
  input: ActionRegistrationInput,
  patch: Partial<ActionRegistrationInput["stores"]["ui"]["omnibar"]>,
) {
  input.stores.ui.omnibar = {
    ...input.stores.ui.omnibar,
    ...patch,
  };
}

function map_cross_vault_items(
  result: Awaited<
    ReturnType<
      ActionRegistrationInput["services"]["search"]["search_notes_all_vaults"]
    >
  >,
): OmnibarItem[] {
  return result.groups.flatMap((group) =>
    group.results.map((entry) => ({
      kind: "cross_vault_note" as const,
      note: entry.note,
      vault_id: group.vault_id,
      vault_name: group.vault_name,
      vault_note_count: group.vault_note_count,
      vault_last_opened_at: group.vault_last_opened_at,
      vault_is_available: group.vault_is_available,
      score: entry.score,
      snippet: entry.snippet,
      snippet_page: entry.snippet_page,
      line: entry.line,
    })),
  );
}

function create_note_items(input: ActionRegistrationInput): OmnibarItem[] {
  const { query, scope, search_failed, kind_filters } = input.stores.ui.omnibar;
  const parsed = parse_search_query(query);
  const can_create =
    input.stores.vault.vault !== null &&
    scope === "current_vault" &&
    !search_failed &&
    (kind_filters.length === 0 || kind_filters.includes("notes"));
  const is_plain_text =
    parsed.domain === "notes" &&
    parsed.scope === "all" &&
    !parsed.path_filter &&
    !looks_structured(query);
  if (!can_create || !is_plain_text) return [];
  return build_create_note_items(
    query,
    input.stores.search.omnibar_items_raw,
    input.stores.notes.notes,
  );
}

function apply_omnibar_view(input: ActionRegistrationInput) {
  const { file_type_filters, sort_mode, sort_ascending, query, scope } =
    input.stores.ui.omnibar;
  const raw = input.stores.search.omnibar_items_raw;
  const trimmed_query = query.trim();
  const kind_filters = trimmed_query.startsWith(">")
    ? []
    : input.stores.ui.omnibar.kind_filters;
  // Folders fuzzy-match into every current-vault query (`prior` surfaces
  // `4_PROJ/prior`); structured syntax (`>`, `#`, quotes) cannot match a path
  // and self-excludes. Kind filters narrow to folders-only below.
  const show_folders =
    scope === "current_vault" &&
    (trimmed_query.length > 0 || kind_filters.includes("folders"));
  const folder_items: OmnibarItem[] = show_folders
    ? filter_folder_paths(trimmed_query, input.stores.notes.folder_paths).map(
        (path) => ({ kind: "folder", path }),
      )
    : [];
  const filtered = apply_kind_filters(
    apply_file_type_filters([...raw, ...folder_items], file_type_filters),
    kind_filters,
  );
  const sorted = sort_omnibar_items(
    filtered,
    sort_mode,
    {
      access_history: input.stores.notes.note_access_history,
      recent_command_ids: input.stores.ui.recent_command_ids,
    },
    sort_ascending,
  );
  input.stores.search.set_omnibar_items([
    ...sorted,
    ...create_note_items(input),
  ]);
}

function clamp_selected_index(input: ActionRegistrationInput) {
  const item_count = input.stores.search.omnibar_items.length;
  if (item_count === 0) {
    return 0;
  }
  return Math.min(input.stores.ui.omnibar.selected_index, item_count - 1);
}

function is_file_tree_focused(): boolean {
  if (typeof document === "undefined") return false;
  const active = document.activeElement;
  if (!active) return false;
  return Boolean(
    (active as HTMLElement).closest?.('[data-vim-nav-region="file_tree"]'),
  );
}

function cancel_search(run: OmnibarSearchRun) {
  if (run.debounce_timer !== null) clearTimeout(run.debounce_timer);
  run.debounce_timer = null;
  run.confirm_first_result = false;
  run.revision += 1;
}

function has_no_search_text(query: string): boolean {
  const trimmed = query.trim();
  return trimmed === "" || trimmed === ">";
}

function show_available_commands(input: ActionRegistrationInput) {
  input.stores.search.set_omnibar_items_raw(
    input.services.search.search_commands(""),
  );
  apply_omnibar_view(input);
}

async function refresh_results(
  input: ActionRegistrationInput,
  run: OmnibarSearchRun,
  debounce_ms = 0,
) {
  cancel_search(run);
  set_omnibar_state(input, { search_failed: false });
  const { query, scope } = input.stores.ui.omnibar;

  if (has_no_search_text(query)) {
    set_omnibar_state(input, { is_searching: false });
    show_available_commands(input);
    input.services.search.reset_search_notes_operation();
    return;
  }
  if (query.trim().startsWith("?")) {
    set_omnibar_state(input, { is_searching: false });
    input.stores.search.clear_omnibar();
    return;
  }

  set_omnibar_state(input, { is_searching: true });
  if (debounce_ms === 0) {
    await run_search(input, run, query, scope);
    return;
  }
  run.debounce_timer = setTimeout(() => {
    run.debounce_timer = null;
    void run_search(input, run, query, scope);
  }, debounce_ms);
}

async function run_search(
  input: ActionRegistrationInput,
  run: OmnibarSearchRun,
  query: string,
  scope: OmnibarScope,
) {
  const revision = run.revision;
  const is_current = () => run.revision === revision;
  try {
    await search_omnibar_query(input, query, scope, is_current);
  } catch (error) {
    if (!is_current()) return;
    log.error("Omnibar search failed", { error: error_message(error) });
    set_omnibar_state(input, { search_failed: true });
    input.stores.search.clear_omnibar();
  }
  if (is_current()) await settle_search(input, run);
}

async function settle_search(
  input: ActionRegistrationInput,
  run: OmnibarSearchRun,
) {
  set_omnibar_state(input, {
    is_searching: false,
    selected_index: clamp_selected_index(input),
  });
  if (!run.confirm_first_result) return;
  run.confirm_first_result = false;
  if (input.stores.ui.omnibar.search_failed) return;
  const first = input.stores.search.omnibar_items[0];
  if (first && first.kind !== "create_note") {
    await confirm_item(input, run, first);
  }
}

function open_omnibar(input: ActionRegistrationInput, run: OmnibarSearchRun) {
  const last_query = input.stores.ui.omnibar.query;
  const query = last_query.trimStart().startsWith(">") ? "" : last_query;
  const folder_path = input.stores.ui.selected_folder_path;

  set_omnibar_state(input, {
    open: true,
    query,
    selected_index: 0,
    scope: "current_vault",
  });
  if (!query.trim() && is_file_tree_focused() && folder_path) {
    input.stores.search.set_folder_scope(folder_path);
  }
  void refresh_results(input, run);
}

function close_omnibar(input: ActionRegistrationInput, run: OmnibarSearchRun) {
  cancel_search(run);
  set_omnibar_state(input, {
    open: false,
    selected_index: 0,
    is_searching: false,
    search_failed: false,
  });
  input.stores.search.set_folder_scope(null);
  input.services.search.reset_search_notes_operation();
}

function clear_cross_vault_open_confirm(input: ActionRegistrationInput) {
  input.stores.ui.cross_vault_open_confirm = {
    open: false,
    target_vault_id: null,
    target_vault_name: "",
    note_path: null,
  };
}

function is_unavailable_vault_error(message: string): boolean {
  const normalized = message.toLowerCase();
  return (
    normalized.includes("vault unavailable") ||
    normalized.includes("could not be found") ||
    normalized.includes("no such file or directory")
  );
}

function mark_vault_unavailable(
  input: ActionRegistrationInput,
  vault_id: VaultId,
) {
  input.stores.vault.set_vault_availability(vault_id, false);
  input.stores.search.set_omnibar_items(
    input.stores.search.omnibar_items.map((item) => {
      if (item.kind !== "cross_vault_note" || item.vault_id !== vault_id) {
        return item;
      }
      return {
        ...item,
        vault_is_available: false,
      };
    }),
  );
}

function set_prefix_items(
  input: ActionRegistrationInput,
  items: OmnibarItem[],
) {
  input.stores.search.set_omnibar_items_raw(items);
  input.stores.search.set_omnibar_items(items);
}

function has_active_note(input: ActionRegistrationInput): boolean {
  return input.stores.tab.active_tab?.kind === "note";
}

function active_note_headings(input: ActionRegistrationInput) {
  return has_active_note(input) ? input.stores.outline.headings : null;
}

function search_local_prefix(
  input: ActionRegistrationInput,
  parsed_query: ReturnType<typeof parse_search_query>,
): boolean {
  switch (parsed_query.domain) {
    case "headings":
      set_prefix_items(
        input,
        build_heading_items(active_note_headings(input), parsed_query.text),
      );
      return true;
    case "line":
      set_prefix_items(
        input,
        build_line_items(has_active_note(input), parsed_query.text),
      );
      return true;
    default:
      return false;
  }
}

async function search_omnibar_query(
  input: ActionRegistrationInput,
  query: string,
  scope: OmnibarScope,
  is_current: () => boolean,
) {
  const parsed_query = parse_search_query(query);
  if (search_local_prefix(input, parsed_query)) return;
  const include_linked =
    input.stores.ui.editor_settings.reference_include_sources_in_search;

  if (scope === "all_vaults" && parsed_query.domain === "notes") {
    const result = await input.services.search.search_notes_all_vaults(
      query,
      include_linked,
    );
    if (!is_current()) return;
    set_omnibar_state(input, { search_failed: result.status === "failed" });
    const raw = map_cross_vault_items(result);
    input.stores.search.set_omnibar_items_raw(raw);
    apply_omnibar_view(input);
    return;
  }

  const settings = input.stores.ui.editor_settings;
  const result = await input.services.search.search_omnibar(
    query,
    settings.semantic_omnibar_enabled,
    include_linked,
    input.stores.search.folder_scope,
  );
  if (!is_current()) return;
  set_omnibar_state(input, { search_failed: result.status === "failed" });
  if (parsed_query.domain === "tags") {
    set_prefix_items(input, result.items);
    return;
  }
  input.stores.search.set_omnibar_items_raw(result.items);
  apply_omnibar_view(input);
}

export async function run_palette_command(
  registry: ActionRegistrationInput["registry"],
  command_id: CommandId,
) {
  if (is_sidebar_view_command(command_id)) {
    const view_id = command_id.slice(SIDEBAR_VIEW_COMMAND_PREFIX.length);
    await registry.execute(ACTION_IDS.ui_set_sidebar_view, view_id);
    return;
  }

  const action_id = COMMAND_TO_ACTION_ID[command_id];

  if (action_id) {
    const argument = COMMAND_ARGUMENT[command_id];
    await (argument === undefined
      ? registry.execute(action_id)
      : registry.execute(action_id, argument));
    return;
  }

  // Handle plugin command
  if (command_id.includes(":")) {
    const [plugin_id] = command_id.split(":");
    // Dispatch to plugin via broadcast or a service that the iframe host listens to
    // For now, we'll use a simple custom event that PluginIframeHost can listen to
    window.dispatchEvent(
      new CustomEvent("carbide:plugin-command", {
        detail: { plugin_id, command_id },
      }),
    );
  }
}

function note_open_payload(note_path: NotePath, line?: number) {
  return {
    note_path,
    cleanup_if_missing: true,
    ...(line !== undefined && { line }),
  };
}

async function confirm_item(
  input: ActionRegistrationInput,
  run: OmnibarSearchRun,
  item: OmnibarItem,
) {
  const { registry } = input;

  switch (item.kind) {
    case "note":
      close_omnibar(input, run);
      await registry.execute(
        ACTION_IDS.note_open,
        note_open_payload(item.note.id, item.line),
      );
      break;
    case "recent_note":
      close_omnibar(input, run);
      await registry.execute(
        ACTION_IDS.note_open,
        note_open_payload(item.note.id),
      );
      break;
    case "cross_vault_note":
      if (
        input.stores.vault.recent_vaults.some(
          (vault) => vault.id === item.vault_id && vault.is_available === false,
        )
      ) {
        mark_vault_unavailable(input, item.vault_id as VaultId);
        return;
      }

      close_omnibar(input, run);
      if (input.stores.vault.vault?.id !== item.vault_id) {
        input.stores.ui.cross_vault_open_confirm = {
          open: true,
          target_vault_id: item.vault_id as VaultId,
          target_vault_name: item.vault_name,
          note_path: item.note.id,
          line: item.line,
        };
        return;
      }
      await registry.execute(
        ACTION_IDS.note_open,
        note_open_payload(item.note.id, item.line),
      );
      break;
    case "command":
      close_omnibar(input, run);
      input.stores.ui.add_recent_command(
        item.command.id,
        COMMANDS_REGISTRY.length,
      );
      await run_palette_command(registry, item.command.id);
      break;
    case "setting":
      close_omnibar(input, run);
      await registry.execute(ACTION_IDS.settings_open, item.setting.key);
      break;
    case "folder":
      close_omnibar(input, run);
      await registry.execute(ACTION_IDS.filetree_reveal_folder, item.path);
      break;
    case "planned_note":
      close_omnibar(input, run);
      await registry.execute(ACTION_IDS.note_open_wiki_link, {
        raw_path: item.target_path,
        base_note_path: "",
        source: "markdown",
      });
      break;
    case "create_note": {
      const folder = input.stores.search.folder_scope;
      close_omnibar(input, run);
      await registry.execute(ACTION_IDS.note_create, {
        title: item.title,
        ...(folder !== null && { folder }),
      });
      break;
    }
    case "heading":
      close_omnibar(input, run);
      await registry.execute(
        ACTION_IDS.outline_scroll_to_heading,
        item.heading_id,
      );
      break;
    case "line":
      close_omnibar(input, run);
      await registry.execute(ACTION_IDS.editor_scroll_to_line, item.line - 1);
      break;
    case "tag":
      await registry.execute(ACTION_IDS.omnibar_set_query, `#${item.tag}`);
      break;
    case "hint":
      break;
  }
}

export function register_omnibar_actions(input: ActionRegistrationInput) {
  const { registry, stores, services } = input;

  const run: OmnibarSearchRun = {
    revision: 0,
    debounce_timer: null,
    confirm_first_result: false,
  };

  registry.register({
    id: ACTION_IDS.editor_scroll_to_line,
    label: "Scroll Editor to Line",
    execute: (line: unknown) => {
      if (typeof line === "number") services.editor.scroll_to_line(line);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_toggle,
    label: "Toggle Omnibar",
    execute: async () => {
      if (stores.ui.omnibar.open) {
        close_omnibar(input, run);
        return;
      }
      set_omnibar_state(input, {
        open: true,
        query: ">",
        selected_index: 0,
        scope: "current_vault",
      });
      await refresh_results(input, run);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_open,
    label: "Open Omnibar",
    execute: () => {
      open_omnibar(input, run);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_open_all_vaults,
    label: "Open Omnibar (All Vaults)",
    execute: async () => {
      set_omnibar_state(input, {
        open: true,
        query: "",
        selected_index: 0,
        scope: "all_vaults",
      });
      await refresh_results(input, run);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_close,
    label: "Close Omnibar",
    execute: () => {
      close_omnibar(input, run);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_set_query,
    label: "Set Omnibar Query",
    execute: async (query: unknown) => {
      set_omnibar_state(input, { query: String(query), selected_index: 0 });
      await refresh_results(input, run, OMNIBAR_SEARCH_DEBOUNCE_MS);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_set_selected_index,
    label: "Set Omnibar Selected Index",
    execute: (index: unknown) => {
      run.confirm_first_result = false;
      set_omnibar_state(input, { selected_index: Number(index) });
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_set_scope,
    label: "Set Omnibar Scope",
    execute: async (scope: unknown) => {
      set_omnibar_state(input, {
        scope: scope as OmnibarScope,
        selected_index: 0,
      });
      stores.search.clear_omnibar();
      await refresh_results(input, run);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_set_folder_scope,
    label: "Set Omnibar Folder Scope",
    execute: async (folder_path: unknown) => {
      const normalized =
        typeof folder_path === "string" && folder_path.trim() !== ""
          ? folder_path
          : null;
      stores.search.set_folder_scope(normalized);
      set_omnibar_state(input, { selected_index: 0 });
      stores.search.clear_omnibar();
      await refresh_results(input, run);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_confirm_item,
    label: "Confirm Omnibar Item",
    execute: async (arg: unknown) => {
      const current_query = stores.ui.omnibar.query.trim();
      if (current_query.startsWith("?")) {
        close_omnibar(input, run);
        const query_text = current_query.slice(1).trim();
        if (query_text) {
          await registry.execute(ACTION_IDS.query_open);
          await registry.execute(ACTION_IDS.query_execute, query_text);
        }
        return;
      }
      const item = arg as OmnibarItem | null | undefined;
      if (!item) {
        run.confirm_first_result = stores.ui.omnibar.is_searching;
        return;
      }
      await confirm_item(input, run, item);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_confirm_cross_vault_open,
    label: "Confirm Open Cross-Vault Note",
    execute: async () => {
      const pending = stores.ui.cross_vault_open_confirm;
      const target_vault_id = pending.target_vault_id;
      const { note_path, line } = pending;
      clear_cross_vault_open_confirm(input);
      if (!target_vault_id || !note_path) {
        return;
      }

      if (stores.vault.vault?.id !== target_vault_id) {
        await registry.execute(ACTION_IDS.vault_select, target_vault_id);
      }
      if (stores.vault.vault?.id !== target_vault_id) {
        const vault_change_error = stores.ui.change_vault.error;
        if (
          vault_change_error &&
          is_unavailable_vault_error(vault_change_error)
        ) {
          mark_vault_unavailable(input, target_vault_id);
        }
        return;
      }

      await registry.execute(
        ACTION_IDS.note_open,
        note_open_payload(note_path, line),
      );
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_cancel_cross_vault_open,
    label: "Cancel Open Cross-Vault Note",
    execute: () => {
      clear_cross_vault_open_confirm(input);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_toggle_file_type_filter,
    label: "Toggle Omnibar File Type Filter",
    execute: (filter: unknown) => {
      const f = filter as OmnibarFileTypeFilter;
      const current = stores.ui.omnibar.file_type_filters;
      const next = current.includes(f)
        ? current.filter((x) => x !== f)
        : [...current, f];
      set_omnibar_state(input, { file_type_filters: next, selected_index: 0 });
      apply_omnibar_view(input);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_toggle_kind_filter,
    label: "Toggle Omnibar Kind Filter",
    execute: (filter: unknown) => {
      const f = filter as OmnibarKindFilter;
      const current = stores.ui.omnibar.kind_filters;
      const next = current.includes(f)
        ? current.filter((x) => x !== f)
        : [...current, f];
      set_omnibar_state(input, { kind_filters: next, selected_index: 0 });
      apply_omnibar_view(input);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_set_sort_mode,
    label: "Set Omnibar Sort Mode",
    execute: (mode: unknown) => {
      set_omnibar_state(input, {
        sort_mode: mode as OmnibarSortMode,
        selected_index: 0,
      });
      apply_omnibar_view(input);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_toggle_sort_order,
    label: "Toggle Omnibar Sort Order",
    execute: () => {
      if (stores.ui.omnibar.sort_mode === "relevance") return;
      set_omnibar_state(input, {
        sort_ascending: !stores.ui.omnibar.sort_ascending,
        selected_index: 0,
      });
      apply_omnibar_view(input);
    },
  });

  registry.register({
    id: ACTION_IDS.omnibar_clear_filters,
    label: "Clear Omnibar Filters",
    execute: async () => {
      const { file_type_filters, kind_filters, sort_mode, sort_ascending } =
        stores.ui.omnibar;
      const has_filters =
        file_type_filters.length > 0 ||
        kind_filters.length > 0 ||
        sort_mode !== "relevance" ||
        !sort_ascending;
      if (has_filters) {
        set_omnibar_state(input, {
          file_type_filters: [],
          kind_filters: [],
          sort_mode: "relevance",
          sort_ascending: true,
          selected_index: 0,
        });
        apply_omnibar_view(input);
      } else if (stores.ui.omnibar.query.trim().length > 0) {
        set_omnibar_state(input, { query: "", selected_index: 0 });
        await refresh_results(input, run);
      }
    },
  });
}
