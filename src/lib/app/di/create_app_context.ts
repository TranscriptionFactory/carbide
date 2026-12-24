import { set_toast_sink } from "$lib/shared/ui/toast_sink";
import type { Ports } from "$lib/app/di/app_ports";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import type { PathMove } from "$lib/shared/utils/path";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { register_actions } from "$lib/app/action_registry/register_actions";
import type { AppMountConfig } from "$lib/features/vault";
import { VaultService } from "$lib/features/vault";
import { NoteService, resolve_relative_asset_path } from "$lib/features/note";
import { FolderService, register_recents_actions } from "$lib/features/folder";
import { SettingsService } from "$lib/features/settings";
import {
  SearchService,
  run_palette_command,
  build_command_context,
  OmnibarAskController,
} from "$lib/features/search";
import {
  EditorService,
  type EditorServiceCallbacks,
} from "$lib/features/editor";
import { ClipService } from "$lib/features/clip";
import { ClipboardService } from "$lib/features/clipboard";
import { ShellService } from "$lib/features/shell";
import { TabService } from "$lib/features/tab";
import { GitService, register_git_actions } from "$lib/features/git";
import { HotkeyService, hotkey_label_for_action } from "$lib/features/hotkey";
import { ThemeService } from "$lib/features/theme";
import {
  LinkRepairService,
  LinksService,
  register_links_actions,
} from "$lib/features/links";
import { SecondaryEditorManager } from "$lib/features/tab";
import {
  register_terminal_actions,
  TerminalService,
} from "$lib/features/terminal";
import {
  DocumentService,
  register_document_actions,
  create_note_export_tauri_adapter,
} from "$lib/features/document";
import {
  GraphService,
  register_graph_actions,
  register_search_graph_actions,
} from "$lib/features/graph";
import { register_window_actions } from "$lib/features/window";
import {
  AiService,
  AgenticEditRunner,
  create_plugin_ai_host,
  register_ai_actions,
} from "$lib/features/ai";
import { RetrievalService } from "$lib/features/rag";
import {
  AssistantChatService,
  AssistantKernelService,
  AssistantSessionService,
  DocumentEditService,
  ProposalApplyService,
  ProposalPersistenceService,
  create_storage_problem_notice,
  ProposalRevertService,
  UnattendedRunService,
  build_unattended_prompt,
  create_proposal_mutation_tauri_adapter,
  build_chat_query_input,
  create_assistant_transport_tauri_adapter,
  register_assistant_actions,
  register_assistant_edit_actions,
  register_assistant_notice_actions,
  register_chat_actions,
  memory_notes_query,
  type AssistantDocumentPort,
  type MemoryIndexPort,
  type OnPathsMoved,
  type ProposalCheckpointPort,
  type ProposalNotePort,
  type RetrievalPort,
} from "$lib/features/assistant";
import {
  BasesService,
  BasesPanel,
  register_bases_actions,
} from "$lib/features/bases";
import { TypesService, register_types_actions } from "$lib/features/types";
import { WatcherService } from "$lib/features/watcher";
import { TaskService, register_task_actions } from "$lib/features/task";
import type { TaskQuery } from "$lib/features/task";
import type { SectionFilter } from "$lib/features/search";
import {
  PluginService,
  PluginSettingsService,
  PluginMarketplaceService,
  register_plugin_actions,
  plugin_http_fetch,
  external_mcp_tauri_adapter,
} from "$lib/features/plugin";
import {
  CanvasService,
  register_canvas_actions,
  register_graph_canvas_actions,
} from "$lib/features/canvas";
import { TagService, register_tag_actions } from "$lib/features/tags";
import {
  LintService,
  apply_lint_text_edits,
  register_lint_actions,
} from "$lib/features/lint";
import { CodeLspService } from "$lib/features/code_lsp";
import { MarkdownLspService } from "$lib/features/markdown_lsp";
import { register_lsp_actions } from "$lib/features/lsp";
import { register_iwe_actions } from "$lib/features/markdown_lsp";
import {
  ToolchainService,
  register_toolchain_actions,
} from "$lib/features/toolchain";
import { QueryService, register_query_actions } from "$lib/features/query";
import { register_vim_nav_actions } from "$lib/features/vim_nav";
import {
  DailyNotesService,
  register_daily_notes_actions,
} from "$lib/features/daily_notes";
import {
  create_logger,
  set_log_entry_callback,
} from "$lib/shared/utils/logger";
import { error_message } from "$lib/shared/utils/error_message";
import {
  MetadataService,
  register_metadata_actions,
} from "$lib/features/metadata";
import {
  ReferenceService,
  register_reference_actions,
  CitationPicker,
} from "$lib/features/reference";
import { McpService, register_mcp_actions } from "$lib/features/mcp";
import { SmartLinksService } from "$lib/features/smart_links";
// STT removed — archived on archive/stt-main
// import { SttService, register_stt_actions } from "$lib/features/stt";
import {
  ZoteroBbtExtension,
  create_zotero_bbt_adapter,
} from "$lib/features/zotero_bbt";
import { PluginManager } from "$lib/features/plugin";
import { CanvasPanel } from "$lib/features/canvas";
import { mount_reactors } from "$lib/reactors";
import { Blocks, PencilRuler, BookMarked, Database } from "@lucide/svelte";
import { create_workspace_reconcile } from "$lib/app/orchestration/workspace_reconcile";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import { is_linked_note_path } from "$lib/shared/types/note";
import type { DiagnosticSource } from "$lib/features/diagnostics";
import { apply_workspace_edit_result } from "$lib/features/lsp";

const log = create_logger("create_app_context");

export type AppContext = ReturnType<typeof create_app_context>;

export function create_app_context(input: {
  ports: Ports;
  now_ms?: () => number;
  default_mount_config: AppMountConfig;
}) {
  const now_ms = input.now_ms ?? (() => Date.now());
  const stores = create_app_stores();
  function require_vault() {
    const vault = stores.vault.vault;
    if (!vault) throw new Error("No active vault");
    return vault;
  }
  set_log_entry_callback((entry) => stores.log.push(entry));
  set_toast_sink(stores.notification);
  const action_registry = new ActionRegistry();
  const workspace_reconcile = create_workspace_reconcile(
    action_registry,
    () => stores.vault.is_vault_mode,
  );

  const plugin_settings_service = new PluginSettingsService(
    stores.plugin_settings,
    stores.vault,
    input.ports.plugin_settings,
  );

  const plugin_service = new PluginService(
    stores.plugin,
    stores.vault,
    input.ports.plugin,
  );

  const plugin_marketplace_service = new PluginMarketplaceService(
    input.ports.marketplace,
    input.ports.settings,
    stores.plugin_marketplace,
    stores.op,
  );

  plugin_service.set_settings_service(
    plugin_settings_service,
    stores.plugin_settings,
  );

  plugin_service.set_diagnostics_store(stores.diagnostics);

  plugin_service.on_plugin_cleanup((plugin_id) => {
    stores.diagnostics.clear_source(`plugin:${plugin_id}` as DiagnosticSource);
  });

  plugin_service.register_sidebar_view({
    id: "canvases",
    label: "Canvases",
    icon: PencilRuler,
    keywords: [
      "board",
      "boards",
      "canvases",
      "canvas",
      "drawings",
      "excalidraw",
      "whiteboard",
    ],
    panel: CanvasPanel,
  });

  plugin_service.register_sidebar_view({
    id: "plugins",
    label: "Plugins",
    icon: Blocks,
    keywords: ["plugins", "extensions", "addons", "marketplace"],
    panel: PluginManager,
  });

  plugin_service.register_sidebar_view({
    id: "references",
    label: "References",
    icon: BookMarked,
    keywords: ["references", "citations", "bibliography", "bibtex", "papers"],
    panel: CitationPicker,
  });

  plugin_service.register_sidebar_view({
    id: "bases",
    label: "Bases",
    icon: Database,
    keywords: ["bases", "database", "table", "properties", "query"],
    panel: BasesPanel,
  });

  const search_service = new SearchService(
    input.ports.search,
    stores.vault,
    stores.op,
    now_ms,
    (command) => {
      if (command.id === "ai_assistant") {
        return stores.ui.editor_settings.ai_enabled;
      }
      if (
        command.id === "toggle_tasks_panel" ||
        command.id === "quick_capture_task" ||
        command.id === "show_tasks_list" ||
        command.id === "show_tasks_kanban" ||
        command.id === "show_tasks_schedule"
      ) {
        return stores.vault.is_vault_mode;
      }
      return true;
    },
    input.ports.index,
    stores.plugin,
    () =>
      build_command_context({
        editor: stores.editor,
        tab: stores.tab,
        git: stores.git,
        ui: stores.ui,
        vault: stores.vault,
      }),
    input.ports.tag,
    input.ports.bases,
    () => stores.notes.note_access_history,
    (vault_id) =>
      stores.assistant_sessions.vault_id === vault_id
        ? stores.assistant_sessions.sessions
        : [],
  );

  let flush_lsp_sync: () => void = () => {};
  let note_service: NoteService | null = null;

  const editor_callbacks: EditorServiceCallbacks = {
    get_hotkey_label: (action_id) =>
      hotkey_label_for_action(stores.ui.hotkeys_config, action_id),
    on_tag_accepted: (tag) =>
      void action_registry.execute(ACTION_IDS.tags_promote, tag),
    resolve_session_link: (target) =>
      search_service.resolve_session_link(target),
    read_note_markdown: (note_path) =>
      note_service?.read_authoritative_markdown(note_path) ??
      Promise.resolve(null),
    commit_note_markdown: (note_path, expected, updated) =>
      note_service?.commit_authoritative_markdown(
        note_path,
        expected,
        updated,
      ) ?? Promise.resolve(false),
    on_command_execute: (command_id: string) =>
      void run_palette_command(action_registry, command_id),
    on_internal_link_click: (raw_path, base_note_path, source, line) =>
      void action_registry.execute(ACTION_IDS.note_open_wiki_link, {
        raw_path,
        base_note_path,
        source,
        ...(line === undefined ? {} : { line }),
      }),
    on_open_document: (file_path, base_note_path) => {
      const resolved =
        file_path.startsWith("./") || file_path.startsWith("../")
          ? resolve_relative_asset_path(base_note_path, file_path)
          : file_path;
      if (is_linked_note_path(resolved)) {
        void reference_service
          .resolve_linked_note_file_path(resolved)
          .then((abs_path) => {
            if (abs_path) {
              void action_registry.execute(ACTION_IDS.document_open, {
                file_path: abs_path,
              });
            }
          });
      } else {
        void action_registry.execute(ACTION_IDS.document_open, {
          file_path: resolved,
        });
      }
    },
    on_external_link_click: (url) =>
      void action_registry.execute(ACTION_IDS.shell_open_url, url),
    on_anchor_link_click: (fragment) => {
      void action_registry.execute(
        ACTION_IDS.outline_scroll_to_fragment,
        fragment,
      );
    },
    on_image_menu_action: (action_id, src) =>
      void action_registry.execute(action_id, src),
    on_image_paste_requested: (note_id, note_path, image) =>
      void action_registry.execute(ACTION_IDS.note_request_image_paste, {
        note_id,
        note_path,
        image,
      }),
    on_file_drop_requested: (note_id, note_path, file) =>
      void action_registry.execute(ACTION_IDS.note_insert_dropped_file, {
        note_id,
        note_path,
        image: file,
      }),
    on_markdown_lsp_hover: async (file_path, line, character) => {
      const vault_id = stores.vault.vault?.id;
      if (!vault_id) return null;
      if (stores.markdown_lsp.status === "running") {
        try {
          const result = await input.ports.markdown_lsp.hover(
            vault_id,
            file_path,
            line,
            character,
          );
          if (result.contents != null) return result;
        } catch {
          /* fall through to code lsp */
        }
      }
      if (code_lsp_service.is_running_for_path(file_path)) {
        try {
          return await code_lsp_service.hover(
            vault_id,
            file_path,
            line,
            character,
          );
        } catch {
          return null;
        }
      }
      return null;
    },
    on_markdown_lsp_hover_result: (result) => {
      stores.lsp.set_hover(result);
    },
    on_markdown_lsp_definition: async (file_path, line, character) => {
      const vault_id = stores.vault.vault?.id;
      if (!vault_id) return [];
      if (stores.markdown_lsp.status === "running") {
        try {
          const results = await input.ports.markdown_lsp.definition(
            vault_id,
            file_path,
            line,
            character,
          );
          if (results.length > 0) return results;
        } catch {
          /* fall through to code lsp */
        }
      }
      if (code_lsp_service.is_running_for_path(file_path)) {
        try {
          const locations = await code_lsp_service.definition(
            vault_id,
            file_path,
            line,
            character,
          );
          return locations.map((loc) => ({
            uri: loc.uri,
            range: {
              start_line: loc.range.start_line,
              start_character: loc.range.start_character,
              end_line: loc.range.end_line,
              end_character: loc.range.end_character,
            },
          }));
        } catch {
          return [];
        }
      }
      return [];
    },
    on_markdown_lsp_definition_navigate: (uri: string) => {
      const vault_path = stores.vault.vault?.path;
      if (!vault_path) return;
      let decoded: string;
      try {
        decoded = decodeURI(uri);
      } catch {
        decoded = uri;
      }
      const prefix = `file://${vault_path}/`;
      if (!decoded.startsWith(prefix)) return;
      const relative_path = decoded.slice(prefix.length);
      void action_registry.execute(ACTION_IDS.note_open, relative_path);
    },
    on_lsp_link_navigate: (path: string) => {
      void action_registry.execute(ACTION_IDS.note_open, path);
    },
    on_lsp_link_open_url: (url: string) => {
      void action_registry.execute(ACTION_IDS.shell_open_url, url);
    },
    get_markdown_lsp_completion_trigger_characters: () =>
      stores.markdown_lsp.completion_trigger_characters,
    on_markdown_lsp_completion: async (file_path, line, character) => {
      flush_lsp_sync();
      const vault_id = stores.vault.vault?.id;
      if (!vault_id) return [];
      const results: Array<{
        label: string;
        detail: string | null;
        insert_text: string | null;
        filter_text: string | null;
        text_edit_range: {
          start_line: number;
          start_character: number;
          end_line: number;
          end_character: number;
        } | null;
      }> = [];
      if (stores.markdown_lsp.status === "running") {
        try {
          const md_items = await input.ports.markdown_lsp.completion(
            vault_id,
            file_path,
            line,
            character,
          );
          results.push(...md_items);
        } catch {
          /* ignore */
        }
      }
      if (code_lsp_service.is_running_for_path(file_path)) {
        try {
          const code_items = await code_lsp_service.completion(
            vault_id,
            file_path,
            line,
            character,
          );
          results.push(
            ...code_items.map((ci) => ({
              ...ci,
              filter_text: null,
              text_edit_range: null,
            })),
          );
        } catch {
          /* ignore */
        }
      }
      return results;
    },
    on_markdown_lsp_inlay_hints: async (file_path) => {
      const vault_id = stores.vault.vault?.id;
      if (
        !vault_id ||
        stores.markdown_lsp.status !== "running" ||
        !stores.markdown_lsp.capabilities?.inlay_hints
      )
        return [];
      try {
        return await input.ports.markdown_lsp.inlay_hints(vault_id, file_path);
      } catch {
        return [];
      }
    },
    on_markdown_lsp_code_actions: async (
      file_path,
      start_line,
      start_character,
      end_line,
      end_character,
    ) => {
      const vault_id = stores.vault.vault?.id;
      if (!vault_id || stores.markdown_lsp.status !== "running") return [];
      try {
        const actions = await input.ports.markdown_lsp.code_actions(
          vault_id,
          file_path,
          start_line,
          start_character,
          end_line,
          end_character,
        );
        stores.markdown_lsp.set_code_actions(actions);
        return actions;
      } catch {
        stores.markdown_lsp.set_code_actions([]);
        return [];
      }
    },
    on_markdown_lsp_code_action_resolve: (action) => {
      void action_registry.execute(
        ACTION_IDS.markdown_lsp_code_action_resolve,
        action,
      );
    },
    on_lsp_code_actions: async (
      file_path,
      start_line,
      start_character,
      end_line,
      end_character,
    ) => {
      const all_actions: Array<{
        title: string;
        kind: string | null;
        data: string | null;
        raw_json: string;
        source: string;
      }> = [];

      const vault_id = stores.vault.vault?.id;
      if (vault_id && stores.markdown_lsp.status === "running") {
        try {
          const md_lsp_actions = await input.ports.markdown_lsp.code_actions(
            vault_id,
            file_path,
            start_line,
            start_character,
            end_line,
            end_character,
          );
          const provider = stores.ui.editor_settings.markdown_lsp_provider;
          const source =
            provider === "iwes"
              ? "IWE"
              : provider === "markdown_oxide"
                ? "Markdown Oxide"
                : "Marksman";
          all_actions.push(...md_lsp_actions.map((a) => ({ ...a, source })));
        } catch {
          /* ignore */
        }
      }

      if (vault_id && code_lsp_service.is_running_for_path(file_path)) {
        try {
          const code_actions = await code_lsp_service.code_actions(
            vault_id,
            file_path,
            start_line,
            start_character,
            end_line,
            end_character,
            [],
          );
          all_actions.push(
            ...code_actions.map((a) => ({
              title: a.title,
              kind: a.kind,
              data: a.data !== null ? String(a.data) : null,
              raw_json: a.raw_json !== null ? String(a.raw_json) : "",
              source: "Code LSP",
            })),
          );
        } catch {
          /* ignore */
        }
      }

      stores.lsp.set_code_actions(all_actions);
      return all_actions;
    },
    on_lsp_code_action_resolve: (action) => {
      void action_registry.execute(ACTION_IDS.lsp_code_action_resolve, action);
    },
  };

  const editor_service = new EditorService(
    input.ports.editor,
    stores.vault,
    stores.editor,
    stores.op,
    editor_callbacks,
    search_service,
    stores.outline,
    input.ports.assets,
    input.ports.tag,
    stores.reference,
    input.ports.notes,
    stores.notes,
    stores.bases,
  );

  const settings_service = new SettingsService(
    input.ports.vault_settings,
    input.ports.settings,
    stores.vault,
    stores.op,
    now_ms,
  );

  const watcher_service = new WatcherService(input.ports.watcher);

  const mcp_service = new McpService(input.ports.mcp, stores.mcp);

  const smart_links_service = new SmartLinksService(
    input.ports.search,
    stores.vault,
    stores.smart_links,
  );

  const link_repair_service = new LinkRepairService(
    input.ports.notes,
    input.ports.search,
    input.ports.index,
    stores.editor,
    stores.tab,
    (path) => {
      editor_service.close_buffer(path);
    },
    (path, mtime_ms) => {
      if (mtime_ms === undefined) watcher_service.suppress_next(path);
      else watcher_service.record_self_write(path, mtime_ms);
    },
    () => ({
      primary: editor_service,
      secondary: secondary_editor_manager.get_editor(),
      secondary_store: secondary_editor_manager.get_editor_store(),
      is_vault_open: (vault_id) => stores.vault.vault?.id === vault_id,
    }),
  );

  const folder_service = new FolderService(
    input.ports.notes,
    input.ports.index,
    stores.vault,
    stores.notes,
    stores.editor,
    stores.tab,
    stores.op,
    now_ms,
    link_repair_service,
    watcher_service,
    {
      repath_open_notes: (repath) => note_service?.repath_open_notes(repath),
      during_move: (paths, move) =>
        note_service ? note_service.during_move(paths, move) : move(),
    },
    (moves) => {
      follow_open_files(moves);
    },
  );

  const shell_service = new ShellService(input.ports.shell);

  const clipboard_service = new ClipboardService(
    input.ports.clipboard,
    stores.editor,
    stores.op,
    now_ms,
  );

  const git_service = new GitService(
    input.ports.git,
    stores.vault,
    stores.git,
    stores.op,
    now_ms,
    (path) => {
      watcher_service.suppress_next(path);
    },
  );

  const hotkey_service = new HotkeyService(
    input.ports.settings,
    stores.op,
    now_ms,
    input.ports.menu,
  );

  const theme_service = new ThemeService(
    input.ports.settings,
    stores.op,
    now_ms,
  );

  const vault_service = new VaultService(
    input.ports.vault,
    input.ports.notes,
    input.ports.index,
    input.ports.settings,
    input.ports.vault_settings,
    stores.vault,
    stores.notes,
    stores.editor,
    stores.op,
    stores.search,
    now_ms,
  );

  const secondary_editor_manager = new SecondaryEditorManager(
    input.ports.editor,
    stores.vault,
    stores.op,
    stores.tab,
    editor_callbacks,
  );
  editor_service.set_side_pane({
    get_editor: () => secondary_editor_manager.get_editor(),
    is_focused: () => stores.tab.active_pane === "secondary",
  });

  note_service = new NoteService(
    input.ports.notes,
    input.ports.index,
    input.ports.assets,
    stores.vault,
    stores.notes,
    stores.editor,
    stores.op,
    editor_service,
    now_ms,
    link_repair_service,
    (path, detail) => {
      if (detail?.mtime_ms !== undefined) {
        watcher_service.record_self_write(path, detail.mtime_ms);
        return;
      }
      if (detail?.kind === "move_start") {
        watcher_service.begin_move(path);
        return;
      }
      if (detail?.kind === "move_end") {
        watcher_service.end_move(path);
        return;
      }
      watcher_service.suppress_next(
        path,
        detail?.kind === "removal" ? ["removal"] : ["change"],
      );
    },
    secondary_editor_manager,
    stores.parsed_note_cache,
    stores.diagnostics,
    // Format-on-save policy lives here so NoteService stays UIStore-free;
    // lint_service is constructed later in this scope but exists long
    // before the first save runs.
    {
      format: async (path, markdown) => {
        if (!stores.ui.editor_settings.lint_format_on_save) return null;
        if (!stores.lint.is_running) return null;
        const edits = await lint_service.format_file(
          String(path),
          markdown,
          stores.ui.editor_settings.lint_formatter,
        );
        if (edits.length === 0) return null;
        const formatted = apply_lint_text_edits(markdown, edits);
        if (formatted === markdown) return null;
        return as_markdown_text(formatted);
      },
      on_applied: (path, markdown) => {
        void lint_service.notify_file_changed(String(path), markdown);
      },
    },
    stores.tab,
  );

  const links_service = new LinksService(
    input.ports.search,
    stores.vault,
    stores.links,
    input.ports.markdown_lsp,
    stores.markdown_lsp,
    input.ports.tag,
    note_service,
    stores.tab,
    input.ports.index,
  );

  const tab_service = new TabService(
    input.ports.vault_settings,
    stores.vault,
    stores.tab,
    note_service,
  );

  const document_service = new DocumentService(
    input.ports.document,
    stores.vault,
    stores.document,
    now_ms,
    undefined,
    create_note_export_tauri_adapter(),
    input.ports.trusted_html,
    input.ports.reading_position,
    (path) => {
      watcher_service.suppress_next(path);
    },
  );

  const clip_service = new ClipService(
    input.ports.clip,
    input.ports.assets,
    note_service,
    document_service,
    stores.vault,
    stores.notes,
    stores.op,
    now_ms,
  );

  const terminal_service = new TerminalService(
    input.ports.terminal,
    stores.terminal,
  );

  const lint_service = new LintService(
    input.ports.lint,
    stores.lint,
    stores.vault,
    stores.editor,
    stores.op,
    stores.diagnostics,
  );

  const code_lsp_service = new CodeLspService(
    input.ports.code_lsp,
    stores.code_lsp,
    stores.diagnostics,
  );
  code_lsp_service.start();

  const markdown_lsp_service = new MarkdownLspService(
    input.ports.markdown_lsp,
    stores.markdown_lsp,
    stores.vault,
    stores.diagnostics,
  );

  const graph_service = new GraphService(
    input.ports.graph,
    input.ports.search,
    search_service,
    stores.vault,
    stores.editor,
    stores.graph,
    stores.search_graph,
  );

  // The probe port is an object literal closing over ai_service on purpose: neither a
  // bare method reference nor a pass-through lambda preserves a class receiver, so a
  // `this`-using method would break however the resolver forwards it. The kernel is
  // built first because every AI service now runs through it; the lambda defers to
  // ai_service, so the cycle resolves at call time — and is annotated because that
  // same cycle is circular to infer.
  const assistant_kernel: AssistantKernelService = new AssistantKernelService({
    transport: create_assistant_transport_tauri_adapter(),
    probe: {
      detect_status: async (config) => (await ai_service.detect(config)).status,
    },
    run_store: stores.assistant_runs,
    vault_path: () => stores.vault.vault?.path ?? null,
    providers: () => stores.ui.editor_settings.ai_providers,
    default_provider_id: () => stores.ui.editor_settings.ai_default_provider_id,
    execution_timeout_seconds: () =>
      stores.ui.editor_settings.ai_execution_timeout_seconds,
  });

  const ai_service = new AiService(
    input.ports.ai,
    stores.vault,
    assistant_kernel,
    input.ports.search,
  );

  const assistant_sessions_service = new AssistantSessionService(
    input.ports.assistant_persistence,
    assistant_kernel,
    create_storage_problem_notice("chats"),
  );

  const assistant_proposal_persistence = new ProposalPersistenceService(
    input.ports.assistant_proposal_persistence,
  );

  const retrieval_service = new RetrievalService(
    input.ports.search,
    input.ports.notes,
    stores.vault,
    input.ports.tag,
    input.ports.bases,
    () => stores.ui.editor_settings.reference_include_sources_in_search,
  );

  // C3: rag never names RetrievalPort. The adapter is an object literal here,
  // the same arrangement as ProposalCheckpointPort below.
  const retrieval: RetrievalPort = {
    retrieve: (request) => retrieval_service.retrieve(request),
    check_readiness: () => retrieval_service.check_readiness(),
  };

  const memory_index: MemoryIndexPort = {
    list_memory_paths: async () => {
      const vault = stores.vault.vault;
      if (!vault) return [];
      const result = await input.ports.bases.query(
        vault.id,
        memory_notes_query(),
      );
      return result.rows.map((row) => row.note.path);
    },
  };

  const assistant_chat_service = new AssistantChatService(
    retrieval,
    memory_index,
    assistant_kernel,
    () => stores.vault.active_vault_id,
  );

  const bases_service = new BasesService(input.ports.bases, stores.bases);

  const types_service = new TypesService(
    input.ports.types,
    input.ports.notes,
    stores.types,
  );

  const task_service = new TaskService(
    input.ports.task,
    stores.task,
    stores.vault,
    stores.editor,
    (line_number, status) =>
      editor_service.update_task_checkbox(line_number, status),
  );

  const moving_note_service = note_service;
  const canvas_service = new CanvasService(
    input.ports.canvas,
    stores.vault,
    stores.canvas,
    stores.op,
    now_ms,
    input.ports.notes,
    (path, write) => moving_note_service.write_outside_move(path, write),
  );

  const follow_open_files = (moves: readonly PathMove[]) => {
    const is_stored = (path: string) => stores.notes.holds_path(path);
    document_service.follow_moves(moves, is_stored);
    canvas_service.follow_moves(moves, is_stored);
  };
  const repair_boards_after_moves = (moves: readonly PathMove[]) => {
    void action_registry.execute(ACTION_IDS.canvas_repair_refs, moves);
  };

  const tag_service = new TagService(
    input.ports.tag,
    stores.tag,
    stores.vault,
    input.ports.vault_settings,
  );

  const metadata_service = new MetadataService(
    stores.metadata,
    stores.editor,
    editor_service,
    input.ports.metadata,
    stores.notes,
  );

  const toolchain_service = new ToolchainService(
    input.ports.toolchain,
    stores.toolchain,
  );

  const query_service = new QueryService(
    {
      search: input.ports.search,
      index: input.ports.index,
      tags: input.ports.tag,
      bases: input.ports.bases,
    },
    stores.query,
    stores.vault,
    input.ports.saved_query,
    stores.op,
  );

  const daily_notes_service = new DailyNotesService(
    input.ports.notes,
    stores.vault,
    stores.notes,
    now_ms,
    (path) => {
      watcher_service.suppress_next(path);
    },
    input.ports.index,
    stores.daily_notes,
  );

  const reference_service = new ReferenceService(
    input.ports.reference_storage,
    stores.reference,
    stores.vault,
    stores.op,
    now_ms,
    input.ports.citation,
    input.ports.doi_lookup,
    input.ports.linked_source,
    input.ports.vault_settings,
    input.ports.index,
  );

  const zotero_bbt_extension = new ZoteroBbtExtension(
    create_zotero_bbt_adapter(),
  );
  reference_service.register_extension(zotero_bbt_extension);

  // STT removed — archived on archive/stt-main
  // const stt_service = new SttService(
  //   input.ports.stt,
  //   stores.stt,
  //   editor_service,
  //   stores.op,
  //   now_ms,
  // );

  const on_paths_moved: OnPathsMoved = (moves, chat_ids) => {
    const { vault_id } = stores.assistant_sessions;
    for (const id of stores.assistant_chat.move_scope_paths(moves, chat_ids)) {
      const session = stores.assistant_sessions.get_loaded(id);
      if (!vault_id || !session) continue;
      void assistant_sessions_service.save_session(vault_id, session);
    }
  };

  const base_action_input = {
    registry: action_registry,
    workspace_reconcile,
    secondary_editor: () => secondary_editor_manager.get_editor(),
    on_paths_moved,
    on_files_moved: (moves: readonly PathMove[]) => {
      follow_open_files(moves);
      repair_boards_after_moves(moves);
    },
    follow_open_files,
    repair_boards_after_moves,
    save_boards_under: (path: string) =>
      canvas_service.save_dirty_under(path, (tab_id) =>
        stores.tab.tabs.some((tab) => tab.id === tab_id),
      ),
    chats_scoped_to: (path: string) =>
      stores.assistant_chat.chats_scoped_to(path),
    stores: {
      ui: stores.ui,
      vault: stores.vault,
      notes: stores.notes,
      editor: stores.editor,
      op: stores.op,
      search: stores.search,
      tab: stores.tab,
      git: stores.git,
      outline: stores.outline,
      graph: stores.graph,
      bases: stores.bases,
      task: stores.task,
      parsed_note_cache: stores.parsed_note_cache,
      reference: stores.reference,
      assistant_proposals: stores.assistant_proposals,
      // stt: stores.stt,
    },
    services: {
      vault: vault_service,
      note: note_service,
      folder: folder_service,
      settings: settings_service,
      search: search_service,
      editor: editor_service,
      clipboard: clipboard_service,
      shell: shell_service,
      tab: tab_service,
      git: git_service,
      hotkey: hotkey_service,
      theme: theme_service,
      bases: bases_service,
      task: task_service,
      query: query_service,
      plugin: plugin_service,
      plugin_settings: plugin_settings_service,
      reference: reference_service,
      smart_links: smart_links_service,
      mcp: mcp_service,
      document: document_service,
      clip: clip_service,
      retrieval: retrieval_service,
      assistant_chat: assistant_chat_service,
      assistant_sessions: assistant_sessions_service,
      ai: ai_service,
    },
    default_mount_config: input.default_mount_config,
  };

  register_actions(base_action_input);
  register_git_actions({
    ...base_action_input,
    canvas_service,
    canvas_store: stores.canvas,
    document_store: stores.document,
  });

  register_links_actions(action_registry, editor_service, links_service);

  plugin_service.initialize_rpc({
    services: {
      note: {
        async read_note(note_path) {
          const vault = stores.vault.vault;
          if (!vault) throw new Error("No active vault");
          return input.ports.notes.read_note(vault.id, as_note_path(note_path));
        },
        async create_note(note_path, markdown) {
          const vault = stores.vault.vault;
          if (!vault) throw new Error("No active vault");
          const note = await input.ports.notes.create_note(
            vault.id,
            as_note_path(note_path),
            as_markdown_text(markdown),
          );
          stores.notes.add_note(note);
          await input.ports.index.upsert_note(vault.id, note.path);
          return note;
        },
        async write_note(note_path, markdown) {
          const vault = stores.vault.vault;
          if (!vault) throw new Error("No active vault");
          // Plugins may query the index right after this resolves, so the
          // RPC keeps read-your-writes and waits for the upsert to commit.
          return input.ports.notes.write_and_index_note(
            vault.id,
            as_note_path(note_path),
            as_markdown_text(markdown),
            undefined,
            true,
          );
        },
        async delete_note(note_path) {
          const note = await note_service.find_note(as_note_path(note_path));
          if (!note) throw new Error("Note not found");
          return note_service.delete_note(note);
        },
        async list_notes() {
          const vault = stores.vault.vault;
          if (!vault) throw new Error("No active vault");
          const notes = await input.ports.notes.list_notes(vault.id);
          return notes.map((n) => n.path);
        },
        async read_asset(asset_path) {
          const vault = stores.vault.vault;
          if (!vault) throw new Error("No active vault");
          const url = await input.ports.assets.resolve_asset_url(
            vault.id,
            asset_path as import("$lib/shared/types/ids").AssetPath,
          );
          const response = await fetch(url);
          if (!response.ok)
            throw new Error(`Failed to fetch asset: ${asset_path}`);
          const mime_type =
            response.headers.get("content-type") ?? "application/octet-stream";
          const buffer = await response.arrayBuffer();
          const bytes = new Uint8Array(buffer);
          let binary = "";
          for (const byte of bytes) {
            binary += String.fromCharCode(byte);
          }
          const data = btoa(binary);
          return { data, mime_type };
        },
      },
      editor: editor_service,
      plugin: plugin_service,
    },
    stores: {
      notes: stores.notes,
      editor: stores.editor,
      tab: stores.tab,
      vault: stores.vault,
    },
    search: {
      async fts(query, limit) {
        const vault = require_vault();
        const hits = await input.ports.search.search_notes(
          vault.id,
          { raw: query, text: query, scope: "content", domain: "notes" },
          limit,
        );
        return hits.map((h) => ({ path: h.note.path, score: h.score }));
      },
      async tags() {
        return input.ports.tag.list_all_tags(require_vault().id);
      },
      async notes_for_tag(tag) {
        return input.ports.tag.get_notes_for_tag(require_vault().id, tag);
      },
    },
    diagnostics: {
      push(source_id, file_path, diagnostics) {
        const source = source_id as DiagnosticSource;
        stores.diagnostics.push(source, file_path, diagnostics);
      },
      clear(source_id, file_path) {
        const source = source_id as DiagnosticSource;
        if (file_path) {
          stores.diagnostics.clear_file(source, file_path);
        } else {
          stores.diagnostics.clear_source(source);
        }
      },
    },
    metadata: {
      async query(query: import("$lib/features/bases").BaseQuery) {
        return input.ports.bases.query(require_vault().id, query);
      },
      async list_properties() {
        return input.ports.bases.list_properties(require_vault().id);
      },
      async get_backlinks(note_path) {
        const snapshot = await input.ports.search.get_note_links_snapshot(
          require_vault().id,
          note_path,
        );
        return snapshot.backlinks.map((n) => ({ path: n.path }));
      },
      async get_stats(note_path) {
        return input.ports.search.get_note_stats(require_vault().id, note_path);
      },
      async get_file_cache(note_path) {
        return input.ports.search.get_file_cache(require_vault().id, note_path);
      },
    },
    tasks: {
      async query(query: TaskQuery) {
        return input.ports.task.queryTasks(require_vault().id, query);
      },
    },
    sections: {
      async query(filter: SectionFilter) {
        return input.ports.search.query_sections(require_vault().id, filter);
      },
    },
    mcp: {
      async list_tool_definitions() {
        return input.ports.mcp.list_tool_definitions();
      },
      async call_tool(tool_name, tool_arguments) {
        return input.ports.mcp.call_tool(tool_name, tool_arguments);
      },
    },
    network: {
      fetch: plugin_http_fetch,
    },
    actions: {
      list() {
        return action_registry.get_all().map((a) => {
          const summary: { id: string; label: string; shortcut?: string } = {
            id: a.id,
            label: a.label,
          };
          if (a.shortcut) summary.shortcut = a.shortcut;
          return summary;
        });
      },
      available() {
        return action_registry.get_available().map((a) => {
          const summary: { id: string; label: string; shortcut?: string } = {
            id: a.id,
            label: a.label,
          };
          if (a.shortcut) summary.shortcut = a.shortcut;
          return summary;
        });
      },
      async execute(id, args) {
        await action_registry.execute(id, ...args);
      },
    },
    export: {
      async save_binary(data, default_filename, filters) {
        const { save } = await import("@tauri-apps/plugin-dialog");
        const { invoke } = await import("@tauri-apps/api/core");
        const file_path = await save({
          title: "Save file",
          defaultPath: default_filename,
          filters: filters ?? [{ name: "All files", extensions: ["*"] }],
        });
        if (!file_path) return { success: false, path: null };
        await invoke("write_bytes_to_path", { path: file_path, data });
        return { success: true, path: file_path };
      },
    },
    ai: create_plugin_ai_host({
      ai_enabled: () => stores.ui.editor_settings.ai_enabled,
      default_provider_id: () =>
        stores.ui.editor_settings.ai_default_provider_id,
      execution_timeout_seconds: () =>
        stores.ui.editor_settings.ai_execution_timeout_seconds,
      resolve_provider: (requested_id) =>
        assistant_kernel.resolve_provider(requested_id),
      vault_path: () => stores.vault.vault?.path ?? null,
      open_note: () => {
        const open_note = stores.editor.open_note;
        if (!open_note) return null;
        return {
          path: open_note.meta.path,
          title: open_note.meta.title,
          markdown: open_note.markdown,
        };
      },
      execute: (execute_input) => ai_service.execute_streaming(execute_input),
    }),
    sidecar: external_mcp_tauri_adapter,
  });

  register_plugin_actions(
    base_action_input,
    plugin_service,
    plugin_marketplace_service,
  );

  register_terminal_actions({
    ...base_action_input,
    terminal_store: stores.terminal,
    terminal_service,
    ui_store: stores.ui,
  });

  register_document_actions({
    ...base_action_input,
    document_service,
    document_store: stores.document,
    canvas_store: stores.canvas,
  });

  register_window_actions({
    ...base_action_input,
    window_port: input.ports.window,
  });

  // I5's checkpoint is the undo behind every proposal apply, so the mapping
  // matters: only `no_repo` is "unavailable" (a vault without git still
  // applies, it just cannot promise an undo), and a `created` carrying a
  // warning is still created — the commit landed, only the tag failed, which
  // is how git_actions.ts:347-356 already treats it.
  const proposal_git: ProposalCheckpointPort = {
    create_checkpoint: async (description) => {
      const result = await git_service.create_checkpoint(description);
      switch (result.status) {
        case "created":
          return "created";
        case "skipped":
          return "skipped";
        case "no_repo":
          return "unavailable";
        case "failed":
          return "failed";
      }
    },
  };

  // The proposal port is a read-modify-write with no user to prompt in between,
  // so it carries its own baseline: a write lands only if disk still holds the
  // mtime the proposal was read against. Otherwise the note moved underneath it
  // and the write is dropped rather than forced.
  const proposal_read_mtimes = new Map<string, number>();

  const proposal_mutations = create_proposal_mutation_tauri_adapter(
    () => stores.vault.vault?.id ?? null,
  );

  const proposal_notes: ProposalNotePort = {
    read_note: async (note_path) => {
      const vault_id = stores.vault.vault?.id;
      if (!vault_id) return null;
      try {
        const doc = await note_service.read_note(
          vault_id,
          as_note_path(note_path),
        );
        proposal_read_mtimes.set(note_path, doc.meta.mtime_ms);
        return doc.markdown;
      } catch {
        // A proposal over a note that cannot be read is stale, not failed.
        return null;
      }
    },
    write_note: async (note_path, content) => {
      const path = as_note_path(note_path);
      const expected_mtime = proposal_read_mtimes.get(note_path);
      try {
        await note_service.write_note_content(
          path,
          as_markdown_text(content),
          expected_mtime,
        );
      } catch (error) {
        tab_service.mark_conflict(path);
        log.warn("Proposal write skipped: note changed on disk", {
          note_path,
          error: error_message(error),
        });
        // Rethrow: a swallowed failure here made apply_batch bucket the
        // proposal as `applied`, so the review centre — and now the accept
        // toast — told the user a write had happened that never did.
        throw error;
      }
      proposal_read_mtimes.delete(note_path);
    },
  };

  // Pin 5: where assistant and document meet. The port resolves OPEN
  // document tabs by kind + file_path (tab.id happens to equal file_path
  // today, but that is an implementation detail of open_document_tab).
  const find_document_tab = (path: string) =>
    stores.tab.tabs.find(
      (tab) => tab.kind === "document" && tab.file_path === path,
    );

  const assistant_documents: AssistantDocumentPort = {
    read_document: (path) => {
      const tab = find_document_tab(path);
      if (!tab) return null;
      const context = document_service.get_document_ai_context(tab.id);
      if (!context) return null;
      return {
        path: context.file_path,
        title: context.file_title,
        content: context.content,
      };
    },
    stage_document: (path, content) => {
      const tab = find_document_tab(path);
      if (!tab) return false;
      // PROPOSAL_APPLY: this literal IS the proposal apply path —
      // stage_document is called only by ProposalApplyService after the
      // review queue's accept, and staging touches the buffer, not disk
      // (save-the-tab writes). With the AI panel retired this is
      // apply_document_ai_output's ONLY call site; the I5 gate enforces
      // exactly one.
      const staged = document_service.apply_document_ai_output(tab.id, content);
      if (staged) stores.tab.set_dirty(tab.id, true);
      return staged;
    },
  };

  const active_document_path = () => {
    const active = stores.tab.active_tab;
    if (!active || active.kind !== "document") return null;
    return document_service.get_document_ai_context(active.id)
      ? active.file_path
      : null;
  };

  const proposal_apply = new ProposalApplyService({
    mutations: proposal_mutations,
    ops: stores.op,
    proposals: stores.assistant_proposals,
    notes: proposal_notes,
    git: proposal_git,
    documents: assistant_documents,
    on_paths_moved,
  });

  const proposal_revert = new ProposalRevertService({
    mutations: proposal_mutations,
    ops: stores.op,
    proposals: stores.assistant_proposals,
    notes: proposal_notes,
    git: git_service,
    checkpoint: proposal_git,
    on_paths_moved,
  });

  const unattended_runs = new UnattendedRunService({
    run_starter: assistant_kernel,
    queue: stores.assistant_proposals,
    summaries: stores.assistant_unattended,
    ops: stores.op,
    active_vault_id: () =>
      stores.vault.vault ? String(stores.vault.vault.id) : null,
    build_prompt: (trigger) => build_unattended_prompt(trigger),
    now_ms: () => Date.now(),
  });

  const document_edit_service = new DocumentEditService(assistant_kernel);

  register_ai_actions({
    ...base_action_input,
    ai_service,
    agentic_runner: new AgenticEditRunner(assistant_kernel, git_service),
    assistant_sessions: stores.assistant_sessions,
    assistant_proposals: stores.assistant_proposals,
    assistant_sessions_service,
  });

  register_assistant_actions({
    unattended_runs,
    ...base_action_input,
    assistant_kernel,
    assistant_runs: stores.assistant_runs,
    assistant_sessions: stores.assistant_sessions,
    session_service: assistant_sessions_service,
    assistant_proposals: stores.assistant_proposals,
    proposal_apply,
    proposal_revert,
    chat_store: stores.assistant_chat,
    active_document_path,
  });

  register_assistant_edit_actions({
    ...base_action_input,
    chat_store: stores.assistant_chat,
    assistant_proposals: stores.assistant_proposals,
    assistant_kernel,
    document_edit: document_edit_service,
    session_service: assistant_sessions_service,
    documents: assistant_documents,
    active_document_path,
  });

  register_chat_actions({
    ...base_action_input,
    chat_store: stores.assistant_chat,
    assistant_sessions: stores.assistant_sessions,
    chat_service: assistant_chat_service,
    session_service: assistant_sessions_service,
    documents: assistant_documents,
    assistant_kernel,
    permissions: input.ports.assistant_permissions,
    assistant_proposals: stores.assistant_proposals,
    note_links: link_repair_service,
  });

  register_assistant_notice_actions({
    ...base_action_input,
    assistant_notices: stores.assistant_notices,
    assistant_proposals: stores.assistant_proposals,
  });

  register_graph_actions({
    ...base_action_input,
    graph_store: stores.graph,
    graph_service,
  });

  register_search_graph_actions({
    ...base_action_input,
    search_graph_store: stores.search_graph,
    graph_service,
  });

  register_canvas_actions({
    ...base_action_input,
    document_store: stores.document,
    canvas_service,
    mcp_service,
    mcp_store: stores.mcp,
  });

  register_mcp_actions({
    ...base_action_input,
    mcp_service,
    mcp_store: stores.mcp,
  });

  register_graph_canvas_actions({
    ...base_action_input,
    canvas_service,
    graph_store: stores.graph,
    search_graph_store: stores.search_graph,
  });

  register_tag_actions(action_registry, tag_service, stores.tag, stores.ui);
  register_metadata_actions(
    action_registry,
    metadata_service,
    stores.metadata,
    stores.ui,
    stores.vault,
    settings_service,
  );

  register_reference_actions({
    registry: action_registry,
    reference_service,
    reference_store: stores.reference,
    editor_service,
    ui_store: stores.ui,
  });

  register_lint_actions({
    registry: action_registry,
    lint_service,
    lint_store: stores.lint,
    editor_store: stores.editor,
    editor_service,
    ui_store: stores.ui,
    diagnostics_store: stores.diagnostics,
  });

  const workspace_edit_deps = {
    note_service,
    editor_service,
    editor_store: stores.editor,
    tab_store: stores.tab,
    tab_service,
    action_registry,
    op_store: stores.op,
    watcher_service,
    workspace_reconcile,
    is_vault_mode: () => stores.vault.is_vault_mode,
    read_note_content: async (path: string) => {
      const vault_id = stores.vault.vault?.id;
      if (!vault_id) throw new Error("No vault open");
      const doc = await input.ports.notes.read_note(
        vault_id,
        as_note_path(path),
      );
      return doc.markdown;
    },
    uri_to_path: (uri: string) => {
      const vault_path = stores.vault.vault?.path;
      if (!vault_path) return null;
      let decoded: string;
      try {
        decoded = decodeURI(uri);
      } catch {
        decoded = uri;
      }
      const prefix = `file://${vault_path}`;
      if (!decoded.startsWith(prefix)) return null;
      let relative = decoded.slice(prefix.length);
      if (relative.startsWith("/")) relative = relative.slice(1);
      return relative;
    },
  };

  action_registry.register({
    id: ACTION_IDS.markdown_lsp_code_action_resolve,
    label: "Markdown LSP: Resolve Code Action",
    execute: async (action) => {
      const result = await markdown_lsp_service.code_action_resolve(
        (action as { raw_json: string }).raw_json,
      );
      if (result) {
        await apply_workspace_edit_result(result, workspace_edit_deps);
      }
    },
  });

  register_lsp_actions({
    registry: action_registry,
    lsp_store: stores.lsp,
    editor_store: stores.editor,
    editor_service,
    note_service,
    diagnostics_store: stores.diagnostics,
    ui_store: stores.ui,
    op_store: stores.op,
    markdown_lsp_service,
    workspace_edit_deps,
  });

  register_iwe_actions({
    registry: action_registry,
    editor_store: stores.editor,
    markdown_lsp_store: stores.markdown_lsp,
    markdown_lsp_service,
    ui_store: stores.ui,
    workspace_edit_deps,
    command_sink: {
      register: (cmd) => {
        stores.plugin.register_command(cmd);
      },
      unregister: (id) => {
        stores.plugin.unregister_command(id);
      },
    },
  });

  register_toolchain_actions({
    registry: action_registry,
    toolchain_service,
  });

  register_bases_actions(
    action_registry,
    bases_service,
    stores.bases,
    stores.vault,
    stores.ui,
    stores.tab,
    base_action_input,
  );

  register_recents_actions({
    registry: action_registry,
    bases_port: input.ports.bases,
    recents_store: stores.recents,
    vault_store: stores.vault,
    ui_store: stores.ui,
    settings_service,
    now: () => Date.now(),
  });

  register_types_actions(
    action_registry,
    types_service,
    stores.types,
    bases_service,
    stores.bases,
    stores.vault,
    stores.ui,
  );

  register_task_actions(action_registry, task_service, stores.task, stores.ui);

  register_query_actions(
    action_registry,
    query_service,
    stores.ui,
    base_action_input,
  );

  register_daily_notes_actions(action_registry, daily_notes_service, stores.ui);

  // STT removed — archived on archive/stt-main
  // register_stt_actions({
  //   registry: action_registry,
  //   stt_service,
  //   stt_store: stores.stt,
  //   ui_store: stores.ui,
  // });

  register_vim_nav_actions({
    registry: action_registry,
    ui_store: stores.ui,
    notes_store: stores.notes,
    outline_store: stores.outline,
    vim_nav_store: stores.vim_nav,
  });

  const reactor_handles = mount_reactors({
    launch_unattended_run: (trigger) => unattended_runs.run(trigger),
    editor_store: stores.editor,
    ui_store: stores.ui,
    op_store: stores.op,
    notes_store: stores.notes,
    search_store: stores.search,
    vault_store: stores.vault,
    tab_store: stores.tab,
    git_store: stores.git,
    terminal_store: stores.terminal,
    links_store: stores.links,
    graph_store: stores.graph,
    bases_store: stores.bases,
    bases_counts_store: stores.bases_counts,
    editor_service,
    note_service,
    vault_service,
    settings_service,
    tab_service,
    git_service,
    links_service,
    terminal_service,
    graph_service,
    daily_notes_service,
    bases_service,
    types_service,
    folder_service,
    watcher_service,
    action_registry,
    workspace_reconcile,
    secondary_editor_manager,
    document_service,
    task_service,
    plugin_service,
    workspace_index_port: input.ports.index,
    lint_store: stores.lint,
    lint_service,
    markdown_lsp_store: stores.markdown_lsp,
    markdown_lsp_service,
    diagnostics_store: stores.diagnostics,
    metadata_store: stores.metadata,
    metadata_service,
    toolchain_service,
    document_store: stores.document,
    canvas_store: stores.canvas,
    canvas_service,
    code_lsp_service,
    theme_service,
    hotkey_service,
    reference_service,
    reference_store: stores.reference,
    mcp_service,
    assistant_chat_store: stores.assistant_chat,
    assistant_chat_service,
    assistant_sessions_service,
    assistant_kernel,
    assistant_sessions: stores.assistant_sessions,
    tag_store: stores.tag,
    tag_service,
    assistant_notices: stores.assistant_notices,
    assistant_proposals: stores.assistant_proposals,
    assistant_proposal_persistence,
    search_port: input.ports.search,
    // stt_store: stores.stt,
    // stt_service,
  });
  flush_lsp_sync = reactor_handles.flush_lsp_sync;

  const omnibar_ask = new OmnibarAskController({
    query: (ask_input) =>
      assistant_chat_service.query(
        build_chat_query_input({
          ...ask_input,
          settings: stores.ui.editor_settings,
        }),
      ),
    sessions: stores.assistant_sessions,
    resolve_provider: () => assistant_kernel.resolve_provider(),
    insert_at_cursor: (text) => {
      editor_service.insert_text(text);
    },
    can_insert: () => editor_service.focused_editor().get_open_note() !== null,
    open_session: (session_id) => {
      void action_registry.execute(
        ACTION_IDS.assistant_open_session,
        session_id,
      );
    },
  });

  return {
    ports: input.ports,
    stores,
    services: base_action_input.services,
    action_registry,
    omnibar_ask,
    secondary_editor_manager,
    terminal_runtime: terminal_service,
    destroy: () => {
      reactor_handles.cleanup();
      plugin_service.destroy();
      terminal_service.destroy();
      secondary_editor_manager.destroy();
      editor_service.unmount();
      void watcher_service.stop();
      void lint_service.stop();
      void markdown_lsp_service.stop();
      code_lsp_service.stop();
      toolchain_service.dispose();
      void mcp_service.stop();
    },
  };
}
