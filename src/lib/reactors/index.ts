import { create_editor_sync_reactor } from "$lib/reactors/editor_sync.reactor.svelte";
import { create_editor_appearance_reactor } from "$lib/reactors/editor_appearance.reactor.svelte";
import { create_editor_width_reactor } from "$lib/reactors/editor_width.reactor.svelte";
import { create_theme_reactor } from "$lib/reactors/theme.reactor.svelte";
import { create_autosave_reactor } from "$lib/reactors/autosave.reactor.svelte";
import { create_canvas_autosave_reactor } from "$lib/reactors/canvas_autosave.reactor.svelte";
import { create_op_toast_reactor } from "$lib/reactors/op_toast.reactor.svelte";
import { create_recent_notes_persist_reactor } from "$lib/reactors/recent_notes_persist.reactor.svelte";
import { create_starred_persist_reactor } from "$lib/reactors/starred_persist.reactor.svelte";
import { create_tab_dirty_sync_reactor } from "$lib/reactors/tab_dirty_sync.reactor.svelte";
import { create_settings_tab_lifecycle_reactor } from "$lib/reactors/settings_tab_lifecycle.reactor.svelte";
import { create_tab_persist_reactor } from "$lib/reactors/tab_persist.reactor.svelte";
import { create_secondary_note_load_reactor } from "$lib/reactors/secondary_note_load.reactor.svelte";
import { create_git_autocommit_reactor } from "$lib/reactors/git_autocommit.reactor.svelte";
import { create_git_auto_fetch_reactor } from "$lib/reactors/git_auto_fetch.reactor.svelte";
import { create_git_timeline_reactor } from "$lib/reactors/git_timeline.reactor.svelte";
import { create_recent_commands_persist_reactor } from "$lib/reactors/recent_commands_persist.reactor.svelte";
import { create_pane_size_persist_reactor } from "$lib/reactors/pane_size_persist.reactor.svelte";
import { create_find_in_file_reactor } from "$lib/reactors/find_in_file.reactor.svelte";
import { create_backlinks_sync_reactor } from "$lib/reactors/backlinks_sync.reactor.svelte";
import { create_local_links_sync_reactor } from "$lib/reactors/local_links_sync.reactor.svelte";
import { create_watcher_reactor } from "$lib/reactors/watcher.reactor.svelte";
import { create_window_title_reactor } from "$lib/reactors/window_title.reactor.svelte";
import { create_file_open_reactor } from "$lib/reactors/file_open.reactor.svelte";
import { create_conflict_toast_reactor } from "$lib/reactors/conflict_toast.reactor.svelte";
import { ConflictToastManager } from "$lib/reactors/conflict_toast";
import { create_document_cache_reactor } from "$lib/reactors/document_cache.reactor.svelte";
import { create_terminal_reconcile_reactor } from "$lib/reactors/terminal_reconcile.reactor.svelte";
import { create_graph_refresh_reactor } from "$lib/reactors/graph_refresh.reactor.svelte";
import { create_search_graph_lifecycle_reactor } from "$lib/reactors/search_graph_lifecycle.reactor.svelte";
import { create_bases_refresh_reactor } from "$lib/reactors/bases_refresh.reactor.svelte";
import { create_bases_counts_reactor } from "$lib/reactors/bases_counts.reactor.svelte";
import { create_daily_notes_dates_reactor } from "$lib/reactors/daily_notes_dates.reactor.svelte";
import { create_types_refresh_reactor } from "$lib/reactors/types_refresh.reactor.svelte";
import { create_task_sync_reactor } from "$lib/reactors/task_sync.reactor.svelte";
import { create_menu_action_reactor } from "$lib/reactors/menu_action.reactor.svelte";
import { create_menu_accelerators_reactor } from "$lib/reactors/menu_accelerators.reactor.svelte";
import { create_window_close_reactor } from "$lib/reactors/window_close.reactor.svelte";
import { create_embedding_model_loaded_reactor } from "$lib/reactors/embedding_model_loaded.reactor.svelte";
import { create_related_panel_refresh_reactor } from "$lib/reactors/related_panel_refresh.reactor.svelte";
import { create_lint_reactor } from "$lib/reactors/lint.reactor.svelte";
import { create_markdown_lsp_lifecycle_reactor } from "$lib/reactors/markdown_lsp_lifecycle.reactor.svelte";
import { create_lsp_document_sync_reactor } from "$lib/reactors/lsp_document_sync.reactor.svelte";
import { create_code_lsp_document_sync_reactor } from "$lib/reactors/code_lsp_document_sync.reactor.svelte";
import { create_code_lsp_lifecycle_reactor } from "$lib/reactors/code_lsp_lifecycle.reactor.svelte";
import { create_toolchain_lifecycle_reactor } from "$lib/reactors/toolchain_lifecycle.reactor.svelte";
import { create_diagnostics_active_file_reactor } from "$lib/reactors/diagnostics_active_file.reactor.svelte";
import { create_update_check_reactor } from "$lib/reactors/update_check.reactor.svelte";
import { create_metadata_sync_reactor } from "$lib/reactors/metadata_sync.reactor.svelte";
import { create_plugin_lifecycle_reactor } from "$lib/reactors/plugin_lifecycle.reactor.svelte";
import { create_reference_library_load_reactor } from "$lib/reactors/reference_library_load.reactor.svelte";
import { create_trash_purge_reactor } from "$lib/reactors/trash_purge.reactor.svelte";
import { create_linked_source_tree_reactor } from "$lib/reactors/linked_source_tree.reactor.svelte";
import { create_plugin_note_indexed_reactor } from "$lib/reactors/plugin_note_indexed.reactor.svelte";
import { create_plugin_metadata_events_reactor } from "$lib/reactors/plugin_metadata_events.reactor.svelte";
import { create_mcp_autostart_reactor } from "$lib/reactors/mcp_autostart.reactor.svelte";
import { create_session_links_reactor } from "$lib/reactors/session_links.reactor.svelte";
import { create_assistant_sessions_load_reactor } from "$lib/reactors/assistant_sessions_load.reactor.svelte";
import { create_assistant_session_tab_bodies_reactor } from "$lib/reactors/assistant_session_tab_bodies.reactor.svelte";
import { create_assistant_readiness_reactor } from "$lib/reactors/assistant_readiness.reactor.svelte";
import { create_assistant_follow_edits_reactor } from "$lib/reactors/assistant_follow_edits.reactor.svelte";
import { create_assistant_proposals_sync_reactor } from "$lib/reactors/assistant_proposals_sync.reactor.svelte";
import { create_assistant_chat_mcp_bridge_reactor } from "$lib/reactors/assistant_chat_mcp_bridge.reactor.svelte";
import { create_visual_editor_diagnostics_reactor } from "$lib/reactors/visual_editor_diagnostics.reactor.svelte";
import { create_tag_pill_styles_reactor } from "$lib/reactors/tag_pill_styles.reactor.svelte";
// STT removed — archived on archive/stt-main
// import { create_stt_settings_sync_reactor } from "$lib/reactors/stt_settings_sync.reactor.svelte";
// import { create_stt_init_reactor } from "$lib/reactors/stt_init.reactor.svelte";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { EditorStore } from "$lib/features/editor";
import type { UIStore } from "$lib/app";
import type { OpStore } from "$lib/app";
import type { NotesStore } from "$lib/features/note";
import type { VaultStore } from "$lib/features/vault";
import type { TabStore } from "$lib/features/tab";
import type { EditorService } from "$lib/features/editor";
import type { NoteService } from "$lib/features/note";
import type { VaultService } from "$lib/features/vault";
import type { SettingsService } from "$lib/features/settings";
import type { TabService } from "$lib/features/tab";
import type { GitStore } from "$lib/features/git";
import type { GitService } from "$lib/features/git";
import type { LinksService } from "$lib/features/links";
import type {
  SearchPort,
  SearchStore,
  WorkspaceIndexPort,
} from "$lib/features/search";
import type { LinksStore } from "$lib/features/links";
import type { WatcherService } from "$lib/features/watcher";
import type { FolderService } from "$lib/features/folder";
import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { SecondaryEditorManager } from "$lib/features/tab";
import type { DocumentService } from "$lib/features/document";
import type { WorkspaceReconcile } from "$lib/app/orchestration/workspace_reconcile";
import type { TerminalService, TerminalStore } from "$lib/features/terminal";
import type { GraphService, GraphStore } from "$lib/features/graph";
import type {
  BasesService,
  BasesStore,
  BaseCountsStore,
} from "$lib/features/bases";
import type { DailyNotesService } from "$lib/features/daily_notes";
import type { TypesService } from "$lib/features/types";
import type { TaskService } from "$lib/features/task";
import type { LintStore, LintService } from "$lib/features/lint";
import type {
  MarkdownLspStore,
  MarkdownLspService,
} from "$lib/features/markdown_lsp";
import type { MetadataStore, MetadataService } from "$lib/features/metadata";
import type { DiagnosticsStore } from "$lib/features/diagnostics";
import type { PluginService } from "$lib/features/plugin";
import type { ToolchainService } from "$lib/features/toolchain";
import type { DocumentStore } from "$lib/features/document";
import type { CanvasService, CanvasStore } from "$lib/features/canvas";
import type { CodeLspService } from "$lib/features/code_lsp";
import type { ThemeService } from "$lib/features/theme";
import type { HotkeyService } from "$lib/features/hotkey";
import type { ReferenceService, ReferenceStore } from "$lib/features/reference";
import type { McpService } from "$lib/features/mcp";

import type {
  AssistantChatService,
  AssistantChatStore,
  AssistantKernelService,
  AssistantNoticeStore,
  AssistantProposalStore,
  AssistantSessionService,
  AssistantSessionStore,
  ProposalPersistenceService,
} from "$lib/features/assistant";
import { produce_ambient_notices } from "$lib/features/assistant";
import { create_ambient_reactor } from "$lib/reactors/ambient.reactor.svelte";
import {
  create_unattended_trigger_reactor,
  type UnattendedRunLauncher,
} from "$lib/reactors/unattended_trigger.reactor.svelte";
import type { TagService, TagStore } from "$lib/features/tags";
// import type { SttStore, SttService } from "$lib/features/stt";

export type ReactorContext = {
  editor_store: EditorStore;
  ui_store: UIStore;
  op_store: OpStore;
  notes_store: NotesStore;
  search_store: SearchStore;
  vault_store: VaultStore;
  tab_store: TabStore;
  git_store: GitStore;
  terminal_store: TerminalStore;
  links_store: LinksStore;
  graph_store: GraphStore;
  bases_store: BasesStore;
  bases_counts_store: BaseCountsStore;
  editor_service: EditorService;
  note_service: NoteService;
  vault_service: VaultService;
  settings_service: SettingsService;
  tab_service: TabService;
  git_service: GitService;
  links_service: LinksService;
  terminal_service: TerminalService;
  graph_service: GraphService;
  daily_notes_service: DailyNotesService;
  bases_service: BasesService;
  types_service: TypesService;
  watcher_service: WatcherService;
  folder_service: FolderService;
  action_registry: ActionRegistry;
  workspace_reconcile?: WorkspaceReconcile | undefined;
  secondary_editor_manager: SecondaryEditorManager;
  document_service: DocumentService;
  task_service: TaskService;
  plugin_service: PluginService;
  workspace_index_port: WorkspaceIndexPort;
  lint_store: LintStore;
  lint_service: LintService;
  markdown_lsp_store: MarkdownLspStore;
  markdown_lsp_service: MarkdownLspService;
  diagnostics_store: DiagnosticsStore;
  metadata_store: MetadataStore;
  metadata_service: MetadataService;
  toolchain_service: ToolchainService;
  document_store: DocumentStore;
  canvas_store: CanvasStore;
  canvas_service: CanvasService;
  code_lsp_service: CodeLspService;
  theme_service: ThemeService;
  hotkey_service: HotkeyService;
  reference_service: ReferenceService;
  reference_store: ReferenceStore;
  mcp_service: McpService;
  assistant_chat_store: AssistantChatStore;
  assistant_chat_service: AssistantChatService;
  assistant_sessions_service: AssistantSessionService;
  assistant_kernel: AssistantKernelService;
  assistant_sessions: AssistantSessionStore;
  tag_store: TagStore;
  tag_service: TagService;
  assistant_notices: AssistantNoticeStore;
  launch_unattended_run: UnattendedRunLauncher;
  assistant_proposals: AssistantProposalStore;
  assistant_proposal_persistence: ProposalPersistenceService;
  // The first port handed to a reactor positionally alongside
  // WorkspaceIndexPort; ambient reads one indexed snapshot per note and never
  // touches the vault graph.
  search_port: SearchPort;
  // stt_store: SttStore;
  // stt_service: SttService;
};

export type ReactorHandles = {
  cleanup: () => void;
  flush_lsp_sync: () => void;
};

export function mount_reactors(context: ReactorContext): ReactorHandles {
  const conflict_toast_manager = new ConflictToastManager();

  const lsp_sync_handle = create_lsp_document_sync_reactor(
    context.editor_store,
    [
      {
        is_ready: () => context.markdown_lsp_store.status === "running",
        skip_draft: true,
        debounce_ms: 300,
        on_open: (path, content) => {
          void context.markdown_lsp_service
            .did_open(path, content)
            .then(() => context.markdown_lsp_service.document_symbols(path));
        },
        on_change: (path, content) =>
          void context.markdown_lsp_service.did_change(path, content),
        on_save: (path, content) =>
          void context.markdown_lsp_service.did_save(path, content),
        on_close: (path) => {
          context.diagnostics_store.clear_file("markdown_lsp", path);
          void context.markdown_lsp_service.did_close(path);
        },
      },
      {
        is_ready: () => context.lint_store.is_running,
        skip_draft: true,
        debounce_ms: 300,
        on_open: (path, content) =>
          void context.lint_service.notify_file_opened(path, content),
        on_change: (path, content) =>
          void context.lint_service.notify_file_changed(path, content),
        on_close: (path) => void context.lint_service.notify_file_closed(path),
      },
    ],
  );

  const unmounts = [
    create_plugin_note_indexed_reactor(
      context.search_store,
      context.plugin_service,
    ),
    create_editor_sync_reactor(context.editor_store, context.editor_service),
    create_editor_appearance_reactor(
      context.ui_store,
      context.editor_service,
      context.secondary_editor_manager,
    ),
    create_editor_width_reactor(context.ui_store),
    create_autosave_reactor(
      () => context.editor_store,
      context.ui_store,
      context.note_service,
      context.tab_service,
      "primary",
    ),
    create_autosave_reactor(
      () => context.secondary_editor_manager.get_editor_store(),
      context.ui_store,
      context.note_service,
      context.tab_service,
      "secondary",
    ),
    create_canvas_autosave_reactor(
      context.canvas_store,
      context.ui_store,
      context.canvas_service,
    ),
    create_theme_reactor(context.ui_store, context.theme_service),
    create_op_toast_reactor(context.op_store),
    create_recent_notes_persist_reactor(
      context.notes_store,
      context.vault_store,
      context.vault_service,
    ),
    create_starred_persist_reactor(
      context.notes_store,
      context.vault_store,
      context.vault_service,
    ),
    create_tab_dirty_sync_reactor(
      context.editor_store,
      context.tab_store,
      context.tab_service,
      context.secondary_editor_manager,
    ),
    create_conflict_toast_reactor(
      context.editor_store,
      context.tab_store,
      context.tab_service,
      context.note_service,
      conflict_toast_manager,
      context.document_store,
      context.document_service,
    ),
    create_ambient_reactor(
      context.ui_store,
      context.vault_store,
      context.editor_store,
      context.assistant_notices,
      context.search_port,
      produce_ambient_notices,
    ),
    create_unattended_trigger_reactor(
      context.ui_store,
      context.vault_store,
      context.watcher_service,
      context.launch_unattended_run,
    ),
    create_tab_persist_reactor(
      context.tab_store,
      context.vault_store,
      context.tab_service,
    ),
    create_secondary_note_load_reactor(context.tab_store, context.tab_service),
    create_git_autocommit_reactor(
      context.editor_store,
      context.notes_store,
      context.git_store,
      context.ui_store,
      context.git_service,
    ),
    create_git_auto_fetch_reactor(
      context.git_store,
      context.ui_store,
      context.git_service,
    ),
    create_git_timeline_reactor(
      context.editor_store,
      context.git_store,
      context.ui_store,
      context.git_service,
    ),
    create_recent_commands_persist_reactor(
      context.ui_store,
      context.settings_service,
    ),
    create_pane_size_persist_reactor(
      context.ui_store,
      context.settings_service,
    ),
    create_find_in_file_reactor(
      context.ui_store,
      context.editor_store,
      context.editor_service,
      context.search_store,
      context.tab_store,
      context.document_service,
      context.secondary_editor_manager,
    ),
    create_local_links_sync_reactor(
      context.editor_store,
      context.ui_store,
      context.links_service,
    ),
    create_backlinks_sync_reactor(
      context.editor_store,
      context.ui_store,
      context.markdown_lsp_store,
      context.links_store,
      context.links_service,
      context.vault_store,
    ),
    create_window_title_reactor(
      context.vault_store,
      context.tab_store,
      (title) => void getCurrentWindow().setTitle(title),
    ),
    create_file_open_reactor(
      (file_path) =>
        void context.action_registry.execute(
          ACTION_IDS.app_handle_file_open,
          file_path,
        ),
    ),
    create_watcher_reactor(
      context.vault_store,
      context.editor_store,
      context.tab_store,
      context.tab_service,
      context.note_service,
      context.watcher_service,
      context.action_registry,
      context.graph_service,
      context.workspace_reconcile,
      context.document_service,
      context.folder_service,
      context.canvas_service,
    ),
    create_document_cache_reactor(
      context.tab_store,
      context.ui_store,
      context.document_service,
    ),
    create_terminal_reconcile_reactor(
      context.terminal_store,
      context.ui_store,
      context.vault_store,
      context.terminal_service,
    ),
    create_graph_refresh_reactor(
      context.graph_store,
      context.vault_store,
      context.graph_service,
    ),
    create_search_graph_lifecycle_reactor(
      context.tab_store,
      context.ui_store,
      context.graph_service,
    ),
    create_bases_refresh_reactor(context.vault_store, context.bases_service),
    create_bases_counts_reactor(
      context.vault_store,
      context.search_store,
      context.bases_service,
      context.bases_counts_store,
    ),
    create_daily_notes_dates_reactor(
      context.vault_store,
      context.ui_store,
      context.search_store,
      context.notes_store,
      context.daily_notes_service,
    ),
    create_types_refresh_reactor(context.vault_store, context.types_service),
    create_reference_library_load_reactor(
      context.vault_store,
      context.reference_service,
    ),
    create_trash_purge_reactor(context.vault_store, context.note_service),
    create_linked_source_tree_reactor(
      context.vault_store,
      context.reference_store,
      context.notes_store,
      context.ui_store,
    ),
    create_task_sync_reactor(
      context.vault_store,
      context.task_service,
      context.watcher_service,
    ),
    create_menu_action_reactor(
      (action_id) => void context.action_registry.execute(action_id),
      context.ui_store,
    ),
    create_menu_accelerators_reactor(context.ui_store, context.hotkey_service),
    create_window_close_reactor(
      () =>
        void context.action_registry.execute(ACTION_IDS.app_close_requested),
    ),
    create_embedding_model_loaded_reactor(
      context.vault_store,
      context.workspace_index_port,
    ),
    create_related_panel_refresh_reactor(
      context.editor_store,
      context.ui_store,
      context.metadata_store,
      context.links_service,
      context.vault_store,
      context.search_store,
      context.notes_store,
    ),
    create_lint_reactor(
      context.vault_store,
      context.lint_service,
      context.ui_store,
    ),
    create_update_check_reactor(
      () =>
        void context.action_registry.execute(
          ACTION_IDS.app_close_requested,
          "relaunch",
        ),
    ),
    create_metadata_sync_reactor(
      context.editor_store,
      context.ui_store,
      context.metadata_store,
      context.metadata_service,
    ),
    create_plugin_lifecycle_reactor(
      context.vault_store,
      context.plugin_service,
    ),
    create_plugin_metadata_events_reactor(
      context.vault_store,
      context.plugin_service,
    ),
    create_markdown_lsp_lifecycle_reactor(
      context.vault_store,
      context.editor_store,
      context.markdown_lsp_service,
      context.ui_store,
      context.markdown_lsp_store,
      context.action_registry,
    ),
    lsp_sync_handle.cleanup,
    create_diagnostics_active_file_reactor(
      context.editor_store,
      context.diagnostics_store,
    ),
    create_visual_editor_diagnostics_reactor(
      context.diagnostics_store,
      context.editor_service,
      context.ui_store,
      context.editor_store,
    ),
    create_code_lsp_document_sync_reactor(
      context.document_store,
      context.code_lsp_service,
      () => {
        const vault = context.vault_store.vault;
        if (!vault) return null;
        return { id: vault.id, path: vault.path };
      },
    ),
    create_code_lsp_lifecycle_reactor(
      context.vault_store,
      context.code_lsp_service,
    ),
    create_toolchain_lifecycle_reactor(
      context.ui_store,
      context.tab_store,
      context.toolchain_service,
    ),
    create_settings_tab_lifecycle_reactor(
      context.ui_store,
      context.tab_store,
      context.action_registry,
    ),
    create_mcp_autostart_reactor(
      context.vault_store,
      context.ui_store,
      context.mcp_service,
    ),
    create_session_links_reactor(
      context.assistant_sessions,
      context.vault_store,
      context.editor_service,
    ),
    create_assistant_sessions_load_reactor(
      context.assistant_sessions,
      context.assistant_chat_store,
      context.assistant_sessions_service,
      context.vault_store,
      context.ui_store,
      context.assistant_kernel,
    ),
    create_assistant_session_tab_bodies_reactor(
      context.tab_store,
      context.assistant_sessions,
      context.assistant_sessions_service,
    ),
    create_assistant_chat_mcp_bridge_reactor(
      context.assistant_chat_service,
      context.ui_store,
      context.assistant_kernel,
    ),
    create_assistant_readiness_reactor(
      context.assistant_chat_store,
      context.assistant_chat_service,
      context.vault_store,
      context.bases_store,
      context.search_store,
      context.action_registry,
    ),
    create_assistant_follow_edits_reactor(
      context.assistant_chat_store,
      context.tab_store,
      context.vault_store,
      context.action_registry,
    ),
    create_assistant_proposals_sync_reactor(
      context.assistant_proposals,
      context.assistant_proposal_persistence,
      context.vault_store,
    ),
    create_tag_pill_styles_reactor(
      context.tag_store,
      context.vault_store,
      context.tag_service,
    ),
    // STT removed — archived on archive/stt-main
    // create_stt_settings_sync_reactor(context.ui_store, context.stt_store),
    // create_stt_init_reactor(
    //   context.ui_store,
    //   context.stt_store,
    //   context.stt_service,
    // ),
  ];

  return {
    cleanup: () => {
      for (const unmount of unmounts) {
        unmount();
      }
      conflict_toast_manager.dismiss_all();
    },
    flush_lsp_sync: () => lsp_sync_handle.flush(),
  };
}
