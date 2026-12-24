<script lang="ts">
  import { untrack } from "svelte";
  import {
    VaultDialog,
    VaultDashboardDialog,
    ConfirmVaultSwitchDialog,
    unsaved_file_titles,
    OpenFolderChoiceDialog,
    VaultLinksDialog,
    ConfirmCrossVaultOpenDialog,
  } from "$lib/features/vault";
  import {
    DeleteNoteDialog,
    RenameNoteDialog,
    SaveNoteDialog,
    ImagePasteDialog,
    TrashDialog,
  } from "$lib/features/note";
  import {
    RenameFolderDialog,
    CreateFolderDialog,
    FiletreeMoveConflictDialog,
    MoveItemsDialog,
  } from "$lib/features/folder";
  import { SaveCanvasDialog } from "$lib/features/canvas";
  import { AgentConnectDialog } from "$lib/features/mcp";
  import { ClipWebPageDialog } from "$lib/features/clip";
  import type { ClipFormats } from "$lib/features/clip";
  import { Omnibar, type OmnibarAskStatus } from "$lib/features/search";
  import { to_vault_relative_path } from "$lib/features/assistant";
  import { TabCloseConfirmDialog } from "$lib/features/tab";
  import {
    CheckpointDialog,
    AddRemoteDialog,
    DiffViewerDialog,
    DiscardChangesDialog,
  } from "$lib/features/git";
  import { HotkeyRecorderDialog } from "$lib/features/hotkey";
  import HelpDialog from "$lib/app/bootstrap/ui/help_dialog.svelte";
  import WelcomeDialog from "$lib/app/bootstrap/ui/welcome_dialog.svelte";
  import OmniQueryDialog from "$lib/app/bootstrap/ui/omni_query_dialog.svelte";
  import { VimNavCheatsheet } from "$lib/features/vim_nav";
  import { QuickCaptureDialog } from "$lib/features/task";
  import { MissingLinkedSourceDialog } from "$lib/features/reference";
  import { PdfExportDialog, TrustedHtmlDialog } from "$lib/features/document";
  import { IweConfigDialog } from "$lib/features/markdown_lsp";
  import type { PdfExportOptions } from "$lib/shared/types/pdf_export";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import SidebarViewSwitcher from "$lib/app/bootstrap/ui/sidebar_view_switcher.svelte";
  import { ACTION_IDS, combined_sidebar_view_registry } from "$lib/app";
  // STT removed — archived on archive/stt-main
  // import type { DownloadProgress } from "$lib/features/stt";
  import type { OmnibarItem } from "$lib/shared/types/search";
  import type {
    OmnibarScope,
    OmnibarFileTypeFilter,
    OmnibarKindFilter,
    OmnibarSortMode,
  } from "$lib/shared/types/search";
  import type { VaultId } from "$lib/shared/types/ids";

  type Props = {
    hide_choose_vault_button?: boolean;
  };

  let { hide_choose_vault_button = false }: Props = $props();

  const { stores, action_registry, omnibar_ask } = use_app_context();

  let ask_draft = $state("");
  let ask_status = $state<OmnibarAskStatus>("idle");
  let ask_error = $state<string | null>(null);
  let ask_session_id = $state<string | null>(null);

  const ask_session = $derived(
    ask_session_id ? stores.assistant_sessions.get(ask_session_id) : null,
  );

  async function run_ask() {
    ask_status = "running";
    ask_error = null;
    const result = await omnibar_ask.submit(ask_draft, (id: string) => {
      ask_session_id = id;
    });
    ask_status = result.status === "error" ? "error" : "idle";
    ask_error = result.status === "error" ? result.message : null;
  }

  // Reset-on-close is a contract: the controller holds its session_id until
  // told otherwise, so every close path must reset or reopening Ask renders
  // the previous answer as current. This is the only close path today.
  function dismiss_ask() {
    void action_registry.execute(ACTION_IDS.omnibar_close);
    omnibar_ask.reset();
    ask_draft = "";
    ask_session_id = null;
    ask_status = "idle";
    ask_error = null;
  }

  function open_ask_path(path: string) {
    const note_path = to_vault_relative_path(
      String(stores.vault.vault?.path ?? ""),
      path,
    );
    dismiss_ask();
    void action_registry.execute(ACTION_IDS.rag_open_citation, note_path);
  }

  const mcp_server_state = $derived.by(() => {
    if (!stores.ui.editor_settings.mcp_enabled) return "refused";
    return stores.mcp.is_running ? "running" : "stopped";
  });

  const has_vault = $derived(stores.vault.vault !== null);
  const is_vault_mode = $derived(stores.vault.is_vault_mode);

  const ai_configured = $derived(
    stores.ui.settings_dialog.current_settings.ai_enabled &&
      stores.assistant_chat.provider_check?.status === "ready",
  );

  $effect(() => {
    if (!stores.ui.welcome_dialog.open) return;
    void stores.ui.editor_settings.ai_providers;
    untrack(() => void action_registry.execute(ACTION_IDS.rag_check_provider));
  });

  const vault_dashboard_open = $derived(
    is_vault_mode && stores.ui.vault_dashboard.open,
  );

  // Equal z-index lets the page order decide, so the welcome dialog would cover
  // what its steps open. Each condition is the `open` of a mounted dialog: a
  // flag with no dialog on the screen would hide the welcome dialog for good.
  const is_other_dialog_open = $derived(
    vault_dashboard_open ||
      (has_vault &&
        (stores.ui.change_vault.open || stores.ui.sidebar_switcher.open)) ||
      stores.ui.change_vault.confirm_discard_open ||
      stores.ui.folder_open_choice !== null ||
      stores.vault.link_question !== null ||
      stores.ui.omnibar.open ||
      stores.ui.cross_vault_open_confirm.open ||
      stores.ui.help_dialog.open ||
      stores.ui.file_dialog.mode !== null ||
      stores.ui.rename_note_dialog.open ||
      stores.ui.save_note_dialog.open ||
      stores.ui.rename_folder_dialog.open ||
      stores.ui.create_folder_dialog.open ||
      stores.ui.create_canvas_dialog.open ||
      stores.ui.move_items_dialog.open ||
      stores.ui.filetree_move_conflict_dialog.open ||
      stores.ui.clip_web_page_dialog.open ||
      stores.ui.pdf_export_dialog.open ||
      stores.ui.board_connect_dialog.open ||
      stores.ui.trash_dialog.open ||
      stores.ui.mcp_connect_dialog.open ||
      stores.ui.image_paste_dialog.open ||
      stores.ui.tab_close_confirm.open ||
      stores.ui.checkpoint_dialog.open ||
      stores.ui.add_remote_dialog.open ||
      stores.ui.diff_viewer_dialog.open ||
      stores.ui.discard_changes_dialog.open ||
      stores.ui.quick_capture_open ||
      stores.ui.query_builder_open ||
      stores.ui.hotkey_recorder.open ||
      stores.vim_nav.cheatsheet_open ||
      stores.reference.missing_linked_sources.length > 0 ||
      stores.document.pending_trust_request !== null ||
      stores.markdown_lsp.iwe_config_review !== null,
  );

  const sidebar_switcher_views = $derived(
    combined_sidebar_view_registry(stores.plugin.sidebar_views).filter(
      (meta) => !meta.vault_only || is_vault_mode,
    ),
  );
  const vault_dashboard_recent = $derived(
    stores.notes.recent_notes.map((n) => ({
      id: n.id,
      title: n.title,
      path: n.path,
    })),
  );

  const recent_notes_for_display = $derived.by(() => {
    const tab = stores.tab.focused_tab;
    const open_path =
      tab?.kind === "note"
        ? tab.note_path
        : tab?.kind === "document"
          ? tab.file_path
          : null;
    return stores.notes.recent_notes.filter((note) => note.path !== open_path);
  });

  const has_multiple_vaults = $derived(stores.vault.recent_vaults.length > 1);

  const rename_note_error = $derived(stores.op.get("note.rename").error);
  const save_note_error = $derived(stores.op.get("note.save").error);
  const create_folder_error = $derived(stores.op.get("folder.create").error);
  const rename_folder_error = $derived(stores.op.get("folder.rename").error);
  const image_paste_error = $derived(stores.op.get("asset.write").error);

  // STT removed — archived on archive/stt-main
  // let stt_download_progress = $state<DownloadProgress | null>(null);
  // let stt_audio_devices = $state<
  //   { id: string; name: string; is_default: boolean }[]
  // >([]);

  const rename_folder_status = $derived.by(() => {
    const op_state = stores.op.get("folder.rename").status;
    if (op_state === "pending") return "renaming";
    if (op_state === "error") return "error";
    if (stores.ui.rename_folder_dialog.open) return "confirming";
    return "idle";
  });
</script>

{#if has_vault}
  <VaultDialog
    open={stores.ui.change_vault.open}
    on_open_change={(open) => {
      if (!open) {
        void action_registry.execute(ACTION_IDS.vault_close_change);
      }
    }}
    recent_vaults={stores.vault.recent_vaults}
    pinned_vault_ids={stores.vault.pinned_vault_ids}
    current_vault_id={stores.vault.vault?.id ?? null}
    is_loading={stores.ui.change_vault.is_loading}
    error={stores.ui.change_vault.error}
    on_choose_vault_dir={() =>
      void action_registry.execute(ACTION_IDS.vault_choose)}
    on_select_vault={(vault_id: VaultId) =>
      void action_registry.execute(ACTION_IDS.vault_select, vault_id)}
    on_toggle_pin_vault={(vault_id: VaultId) =>
      void action_registry.execute(ACTION_IDS.vault_toggle_pin, vault_id)}
    on_remove_vault={(vault_id: VaultId) =>
      void action_registry.execute(
        ACTION_IDS.vault_remove_from_registry,
        vault_id,
      )}
    {hide_choose_vault_button}
  />

  <VaultDashboardDialog
    open={vault_dashboard_open}
    vault_name={stores.vault.vault?.name ?? null}
    vault_path={stores.vault.vault?.path ?? null}
    stats_status={stores.notes.dashboard_stats.status}
    note_count={stores.notes.dashboard_stats.value?.note_count ?? null}
    folder_count={stores.notes.dashboard_stats.value?.folder_count ?? null}
    recent_notes={vault_dashboard_recent}
    created_at={stores.vault.vault?.created_at ?? null}
    last_opened_at={stores.vault.vault?.last_opened_at ?? null}
    is_available={stores.vault.vault?.is_available ?? null}
    on_open_change={(open) => {
      if (!open) {
        void action_registry.execute(ACTION_IDS.ui_close_vault_dashboard);
      }
    }}
    on_open_note={(note_path) =>
      void action_registry.execute(ACTION_IDS.note_open, {
        note_path,
        cleanup_if_missing: true,
      })}
    on_new_note={() => void action_registry.execute(ACTION_IDS.note_create)}
    on_search_vault={() =>
      void action_registry.execute(ACTION_IDS.omnibar_open)}
    on_open_recent={() => {
      const recent_note = recent_notes_for_display[0];
      if (recent_note) {
        void action_registry.execute(ACTION_IDS.note_open, recent_note.id);
        return;
      }
      void action_registry.execute(ACTION_IDS.omnibar_open);
    }}
    on_view_all_tags={() => {}}
  />

  <SidebarViewSwitcher
    open={stores.ui.sidebar_switcher.open}
    views={sidebar_switcher_views}
    on_select={(id) => {
      void action_registry.execute(ACTION_IDS.ui_set_sidebar_view, id);
      void action_registry.execute(ACTION_IDS.ui_close_sidebar_switcher);
    }}
    on_open_change={(open) => {
      if (!open) {
        void action_registry.execute(ACTION_IDS.ui_close_sidebar_switcher);
      }
    }}
  />
{/if}

<ConfirmVaultSwitchDialog
  open={stores.ui.change_vault.confirm_discard_open}
  is_switching={stores.ui.change_vault.is_loading}
  unsaved_titles={unsaved_file_titles(
    stores.tab.get_dirty_tabs(),
    stores.editor.open_note,
  )}
  error={stores.ui.change_vault.error}
  on_save_and_switch={() =>
    void action_registry.execute(ACTION_IDS.vault_confirm_save_change)}
  on_discard_and_switch={() =>
    void action_registry.execute(ACTION_IDS.vault_confirm_discard_change)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.vault_cancel_discard_change)}
/>

<OpenFolderChoiceDialog
  folder_path={stores.ui.folder_open_choice?.path ?? null}
  on_use_as_vault={() =>
    void action_registry.execute(ACTION_IDS.vault_use_folder_as_vault)}
  on_browse={() => void action_registry.execute(ACTION_IDS.vault_browse_folder)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.vault_cancel_folder_choice)}
/>

<VaultLinksDialog
  question={stores.vault.link_question}
  on_open={() => void action_registry.execute(ACTION_IDS.vault_approve_links)}
  on_cancel={() => void action_registry.execute(ACTION_IDS.vault_refuse_links)}
/>

<DeleteNoteDialog
  open={stores.ui.file_dialog.mode === "delete"}
  note={{
    path: stores.ui.file_dialog.path,
    title: stores.ui.file_dialog.path.split("/").pop() ?? "",
  }}
  is_file
  is_deleting={stores.ui.file_dialog.pending}
  error={stores.ui.file_dialog.error}
  on_confirm={() => void action_registry.execute(ACTION_IDS.file_confirm)}
  on_cancel={() => void action_registry.execute(ACTION_IDS.file_cancel)}
  on_retry={() => void action_registry.execute(ACTION_IDS.file_confirm)}
/>
<RenameNoteDialog
  open={stores.ui.file_dialog.mode === "rename"}
  note={{
    path: stores.ui.file_dialog.path,
    title: stores.ui.file_dialog.path.split("/").pop() ?? "",
  }}
  is_file
  new_name={stores.ui.file_dialog.new_name}
  is_renaming={stores.ui.file_dialog.pending}
  is_checking_conflict={false}
  error={stores.ui.file_dialog.error}
  show_overwrite_confirm={false}
  on_update_name={(name) =>
    void action_registry.execute(ACTION_IDS.file_update_name, name)}
  on_confirm={() => void action_registry.execute(ACTION_IDS.file_confirm)}
  on_confirm_overwrite={() =>
    void action_registry.execute(ACTION_IDS.file_confirm)}
  on_cancel={() => void action_registry.execute(ACTION_IDS.file_cancel)}
  on_retry={() =>
    void action_registry.execute(
      ACTION_IDS.file_update_name,
      stores.ui.file_dialog.new_name,
    )}
/>

<RenameNoteDialog
  open={stores.ui.rename_note_dialog.open}
  note={stores.ui.rename_note_dialog.note}
  new_name={stores.ui.rename_note_dialog.new_name}
  is_renaming={stores.op.is_pending("note.rename")}
  is_checking_conflict={stores.ui.rename_note_dialog.is_checking_conflict}
  error={rename_note_error}
  show_overwrite_confirm={stores.ui.rename_note_dialog.show_overwrite_confirm}
  on_update_name={(name: string) =>
    void action_registry.execute(ACTION_IDS.note_update_rename_name, name)}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.note_confirm_rename)}
  on_confirm_overwrite={() =>
    void action_registry.execute(ACTION_IDS.note_confirm_rename_overwrite)}
  on_cancel={() => void action_registry.execute(ACTION_IDS.note_cancel_rename)}
  on_retry={() => void action_registry.execute(ACTION_IDS.note_retry_rename)}
/>

<RenameFolderDialog
  open={stores.ui.rename_folder_dialog.open}
  folder_path={stores.ui.rename_folder_dialog.folder_path}
  new_name={stores.ui.rename_folder_dialog.new_name}
  status={rename_folder_status}
  error={rename_folder_error}
  on_update_name={(name: string) =>
    void action_registry.execute(ACTION_IDS.folder_update_rename_name, name)}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.folder_confirm_rename)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.folder_cancel_rename)}
  on_retry={() => void action_registry.execute(ACTION_IDS.folder_retry_rename)}
/>

<TrashDialog
  open={stores.ui.trash_dialog.open}
  entries={stores.notes.trashed_entries}
  pending_delete={stores.ui.trash_dialog.pending_delete}
  is_loading={stores.op.is_pending("note.trash_list")}
  is_restoring={stores.op.is_pending("note.restore")}
  is_deleting={stores.op.is_pending("note.trash_delete")}
  error={stores.op.get("note.trash_list").error}
  on_restore={(trash_id: string) =>
    void action_registry.execute(ACTION_IDS.trash_restore, trash_id)}
  on_request_delete={(trash_ids: string[], label: string) =>
    void action_registry.execute(ACTION_IDS.trash_request_delete, {
      trash_ids,
      label,
    })}
  on_confirm_delete={() =>
    void action_registry.execute(ACTION_IDS.trash_confirm_delete)}
  on_cancel_delete={() =>
    void action_registry.execute(ACTION_IDS.trash_cancel_delete)}
  on_close={() => void action_registry.execute(ACTION_IDS.trash_close)}
/>

<MoveItemsDialog
  open={stores.ui.move_items_dialog.open}
  items={stores.ui.move_items_dialog.items}
  target_folder={stores.ui.move_items_dialog.target_folder}
  folder_paths={stores.notes.vault_folder_paths}
  on_update_target={(folder: string) =>
    void action_registry.execute(
      ACTION_IDS.filetree_update_move_target,
      folder,
    )}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.filetree_confirm_move)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.filetree_cancel_move)}
/>

<FiletreeMoveConflictDialog
  open={stores.ui.filetree_move_conflict_dialog.open}
  target_folder={stores.ui.filetree_move_conflict_dialog.target_folder}
  conflicts={stores.ui.filetree_move_conflict_dialog.conflicts}
  on_replace={() =>
    void action_registry.execute(ACTION_IDS.filetree_confirm_move_overwrite)}
  on_keep_both={() =>
    void action_registry.execute(ACTION_IDS.filetree_keep_both_move_conflicts)}
  on_skip={() =>
    void action_registry.execute(ACTION_IDS.filetree_skip_move_conflicts)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.filetree_cancel_move_conflicts)}
/>

<SaveNoteDialog
  open={stores.ui.save_note_dialog.open}
  new_path={stores.ui.save_note_dialog.new_path}
  folder_path={stores.ui.save_note_dialog.folder_path}
  folder_paths={stores.notes.vault_folder_paths}
  is_saving={stores.op.is_pending("note.save")}
  is_checking={stores.ui.save_note_dialog.is_checking_existence}
  show_overwrite_confirm={stores.ui.save_note_dialog.show_overwrite_confirm}
  error={save_note_error}
  on_update_path={(path: string) =>
    void action_registry.execute(ACTION_IDS.note_update_save_path, path)}
  on_update_folder={(folder: string) =>
    void action_registry.execute(ACTION_IDS.note_update_save_folder, folder)}
  on_confirm={() => void action_registry.execute(ACTION_IDS.note_confirm_save)}
  on_confirm_overwrite={() =>
    void action_registry.execute(ACTION_IDS.note_confirm_save_overwrite)}
  on_retry={() => void action_registry.execute(ACTION_IDS.note_retry_save)}
  on_cancel={() => void action_registry.execute(ACTION_IDS.note_cancel_save)}
/>

<ClipWebPageDialog
  open={stores.ui.clip_web_page_dialog.open}
  url={stores.ui.clip_web_page_dialog.url}
  name={stores.ui.clip_web_page_dialog.name}
  folder_path={stores.ui.clip_web_page_dialog.folder_path}
  folder_paths={stores.notes.vault_folder_paths}
  formats={stores.ui.clip_web_page_dialog.formats}
  capture={stores.ui.clip_web_page_dialog.capture}
  is_clipping={stores.op.is_pending("clip.page")}
  on_update_url={(url: string) => {
    stores.ui.clip_web_page_dialog.url = url;
  }}
  on_update_name={(name: string) => {
    stores.ui.clip_web_page_dialog.name = name;
  }}
  on_update_folder={(folder: string) => {
    stores.ui.clip_web_page_dialog.folder_path = folder;
  }}
  on_update_formats={(formats: ClipFormats) => {
    stores.ui.clip_web_page_dialog.formats = formats;
  }}
  on_update_capture={(capture: boolean) => {
    stores.ui.clip_web_page_dialog.capture = capture;
  }}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.clip_web_page_confirm)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.clip_web_page_cancel)}
/>

<PdfExportDialog
  open={stores.ui.pdf_export_dialog.open}
  options={stores.ui.pdf_export_dialog.options}
  on_update={(options: PdfExportOptions) => {
    stores.ui.pdf_export_dialog.options = options;
  }}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.document_export_pdf_confirm)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.document_export_pdf_cancel)}
/>

<CreateFolderDialog
  open={stores.ui.create_folder_dialog.open}
  parent_path={stores.ui.create_folder_dialog.parent_path}
  folder_name={stores.ui.create_folder_dialog.folder_name}
  is_creating={stores.op.is_pending("folder.create")}
  error={create_folder_error}
  on_folder_name_change={(name: string) =>
    void action_registry.execute(ACTION_IDS.folder_update_create_name, name)}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.folder_confirm_create)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.folder_cancel_create)}
/>

<SaveCanvasDialog
  file_type={stores.ui.create_canvas_dialog.file_type}
  open={stores.ui.create_canvas_dialog.open}
  folder_path={stores.ui.create_canvas_dialog.folder_path}
  canvas_name={stores.ui.create_canvas_dialog.canvas_name}
  on_name_change={(name: string) =>
    void action_registry.execute(ACTION_IDS.canvas_update_create_name, name)}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.canvas_confirm_create)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.canvas_cancel_create)}
/>

<AgentConnectDialog
  open={stores.ui.board_connect_dialog.open}
  target={{ kind: "board", path: stores.canvas.watched_board?.path ?? null }}
  server_state={stores.mcp.is_running ? "running" : "stopped"}
  port={stores.mcp.setup_status?.httpPort ?? null}
  on_copy_credential={() =>
    void action_registry.execute(ACTION_IDS.canvas_copy_board_credential)}
  on_copy_command={(command: string) =>
    void action_registry.execute(ACTION_IDS.canvas_copy_board_command, command)}
  on_start_server={() =>
    void action_registry.execute(ACTION_IDS.canvas_start_board_server)}
  on_close={() =>
    void action_registry.execute(ACTION_IDS.canvas_close_board_connect)}
/>

<AgentConnectDialog
  open={stores.ui.mcp_connect_dialog.open}
  target={{
    kind: "vault",
    path: stores.vault.vault ? String(stores.vault.vault.path) : null,
    claude_code_configured:
      stores.mcp.setup_status?.claudeCodeConfigured ?? false,
  }}
  server_state={mcp_server_state}
  port={stores.mcp.setup_status?.httpPort ?? null}
  on_copy_credential={() =>
    void action_registry.execute(ACTION_IDS.mcp_copy_connect_token)}
  on_copy_command={(command: string) =>
    void action_registry.execute(ACTION_IDS.mcp_copy_connect_command, command)}
  on_start_server={() =>
    void action_registry.execute(ACTION_IDS.mcp_start_connect_server)}
  on_open_setting={() =>
    void action_registry.execute(ACTION_IDS.mcp_open_connect_setting)}
  on_close={() => void action_registry.execute(ACTION_IDS.mcp_close_connect)}
/>

<Omnibar
  open={stores.ui.omnibar.open}
  query={stores.ui.omnibar.query}
  selected_index={stores.ui.omnibar.selected_index}
  is_searching={stores.ui.omnibar.is_searching}
  search_failed={stores.ui.omnibar.search_failed}
  scope={stores.ui.omnibar.scope}
  file_type_filters={stores.ui.omnibar.file_type_filters}
  kind_filters={stores.ui.omnibar.kind_filters}
  sort_mode={stores.ui.omnibar.sort_mode}
  sort_ascending={stores.ui.omnibar.sort_ascending}
  items={stores.search.omnibar_items}
  folder_scope={stores.search.folder_scope}
  ask={{
    draft: ask_draft,
    session: ask_session,
    status: ask_status,
    error: ask_error,
    can_insert: stores.editor.open_note !== null,
    provider_label: stores.ui.editor_settings.ai_default_provider_id,
    on_draft_change: (next: string) => (ask_draft = next),
    on_submit: () => void run_ask(),
    on_insert: () => {
      if (omnibar_ask.insert()) dismiss_ask();
    },
    on_promote: () => {
      omnibar_ask.promote();
      dismiss_ask();
    },
    on_stop: () => omnibar_ask.stop(),
    on_dismiss: dismiss_ask,
    on_open_path: open_ask_path,
    on_open_url: (href: string) =>
      void action_registry.execute(ACTION_IDS.shell_open_url, href),
  }}
  recent_notes={recent_notes_for_display}
  recent_command_ids={stores.ui.recent_command_ids}
  hotkeys_config={stores.ui.hotkeys_config}
  {has_multiple_vaults}
  on_open_change={(open) => {
    if (open) {
      void action_registry.execute(ACTION_IDS.omnibar_open);
    } else {
      void action_registry.execute(ACTION_IDS.omnibar_close);
    }
  }}
  on_query_change={(query: string) =>
    void action_registry.execute(ACTION_IDS.omnibar_set_query, query)}
  on_selected_index_change={(index: number) =>
    void action_registry.execute(ACTION_IDS.omnibar_set_selected_index, index)}
  on_scope_change={(scope: OmnibarScope) =>
    void action_registry.execute(ACTION_IDS.omnibar_set_scope, scope)}
  on_toggle_file_type_filter={(filter: OmnibarFileTypeFilter) =>
    void action_registry.execute(
      ACTION_IDS.omnibar_toggle_file_type_filter,
      filter,
    )}
  on_toggle_kind_filter={(filter: OmnibarKindFilter) =>
    void action_registry.execute(ACTION_IDS.omnibar_toggle_kind_filter, filter)}
  on_sort_mode_change={(mode: OmnibarSortMode) =>
    void action_registry.execute(ACTION_IDS.omnibar_set_sort_mode, mode)}
  on_toggle_sort_order={() =>
    void action_registry.execute(ACTION_IDS.omnibar_toggle_sort_order)}
  on_clear_filters={() =>
    void action_registry.execute(ACTION_IDS.omnibar_clear_filters)}
  on_clear_folder_scope={() =>
    void action_registry.execute(ACTION_IDS.omnibar_set_folder_scope, null)}
  on_confirm={(item: OmnibarItem) =>
    void action_registry.execute(ACTION_IDS.omnibar_confirm_item, item)}
  on_view_as_graph={(query: string) => {
    void action_registry.execute(ACTION_IDS.omnibar_close);
    void action_registry.execute(ACTION_IDS.search_graph_open, { query });
  }}
/>

<ImagePasteDialog
  open={stores.ui.image_paste_dialog.open}
  filename={stores.ui.image_paste_dialog.filename}
  estimated_size_bytes={stores.ui.image_paste_dialog.estimated_size_bytes}
  target_folder={stores.ui.image_paste_dialog.target_folder}
  image_bytes={stores.ui.image_paste_dialog.image?.bytes ?? null}
  image_mime_type={stores.ui.image_paste_dialog.image?.mime_type ?? null}
  is_saving={stores.op.is_pending("asset.write")}
  error={image_paste_error}
  on_update_filename={(filename: string) =>
    void action_registry.execute(
      ACTION_IDS.note_update_image_paste_filename,
      filename,
    )}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.note_confirm_image_paste)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.note_cancel_image_paste)}
  on_retry={() =>
    void action_registry.execute(ACTION_IDS.note_confirm_image_paste)}
/>

<ConfirmCrossVaultOpenDialog
  open={stores.ui.cross_vault_open_confirm.open}
  is_switching={stores.ui.change_vault.is_loading}
  target_vault_name={stores.ui.cross_vault_open_confirm.target_vault_name}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.omnibar_confirm_cross_vault_open)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.omnibar_cancel_cross_vault_open)}
/>

<TabCloseConfirmDialog
  open={stores.ui.tab_close_confirm.open}
  tab_title={stores.ui.tab_close_confirm.tab_title}
  remaining_count={stores.ui.tab_close_confirm.pending_dirty_tab_ids.length}
  apply_to_all={stores.ui.tab_close_confirm.apply_to_all}
  has_conflict={stores.ui.tab_close_confirm.has_conflict}
  on_save={() =>
    void action_registry.execute(ACTION_IDS.tab_confirm_close_save)}
  on_discard={() =>
    void action_registry.execute(ACTION_IDS.tab_confirm_close_discard)}
  on_overwrite={() =>
    void action_registry.execute(ACTION_IDS.tab_confirm_close_overwrite)}
  on_cancel={() => void action_registry.execute(ACTION_IDS.tab_cancel_close)}
  on_toggle_apply_to_all={(checked) => {
    stores.ui.tab_close_confirm.apply_to_all = checked;
  }}
/>

<CheckpointDialog
  open={stores.ui.checkpoint_dialog.open}
  description={stores.ui.checkpoint_dialog.description}
  is_loading={stores.git.sync_status === "committing"}
  on_update_description={(value) =>
    void action_registry.execute(
      ACTION_IDS.git_update_checkpoint_description,
      value,
    )}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.git_confirm_checkpoint)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.git_cancel_checkpoint)}
/>

<AddRemoteDialog
  open={stores.ui.add_remote_dialog.open}
  url={stores.ui.add_remote_dialog.url}
  is_loading={stores.op.is_pending("git.add_remote")}
  error={stores.git.error}
  on_update_url={(value) =>
    void action_registry.execute(ACTION_IDS.git_update_remote_url, value)}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.git_confirm_add_remote)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.git_cancel_add_remote)}
/>

<DiffViewerDialog
  open={stores.ui.diff_viewer_dialog.open}
  file_path={stores.ui.diff_viewer_dialog.file_path}
  is_staged={stores.ui.diff_viewer_dialog.file_path
    ? stores.git.staged_paths.has(stores.ui.diff_viewer_dialog.file_path)
    : false}
  is_loading={stores.git.is_loading_working_diff}
  diff={stores.git.working_diff}
  on_close={() => void action_registry.execute(ACTION_IDS.git_close_diff)}
  on_toggle_stage={(path) =>
    void action_registry.execute(ACTION_IDS.git_toggle_stage, path)}
  on_discard={(path) =>
    void action_registry.execute(ACTION_IDS.git_request_discard, {
      file_path: path,
    })}
/>

<DiscardChangesDialog
  open={stores.ui.discard_changes_dialog.open}
  paths={stores.ui.discard_changes_dialog.paths}
  is_discarding={stores.op.is_pending("git.discard")}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.git_confirm_discard)}
  on_cancel={() => void action_registry.execute(ACTION_IDS.git_cancel_discard)}
/>

<QuickCaptureDialog
  open={stores.ui.quick_capture_open}
  on_open_change={(open) => (stores.ui.quick_capture_open = open)}
/>

<OmniQueryDialog />

<WelcomeDialog
  open={stores.ui.welcome_dialog.open && !is_other_dialog_open}
  hotkeys_config={stores.ui.hotkeys_config}
  {has_vault}
  {ai_configured}
  on_close={() => void action_registry.execute(ACTION_IDS.welcome_close)}
  on_choose_vault={() => void action_registry.execute(ACTION_IDS.vault_choose)}
  on_open_help={() => void action_registry.execute(ACTION_IDS.help_open)}
  on_open_settings={(category) => {
    void action_registry.execute(ACTION_IDS.welcome_close);
    void action_registry.execute(ACTION_IDS.settings_open, category);
  }}
  on_open_omnibar={() => void action_registry.execute(ACTION_IDS.omnibar_open)}
  on_open_docs={(url) =>
    void action_registry.execute(ACTION_IDS.shell_open_url, url)}
  on_open_dashboard={() =>
    void action_registry.execute(ACTION_IDS.ui_open_vault_dashboard)}
/>

<HelpDialog
  open={stores.ui.help_dialog.open}
  guide={stores.ui.help_dialog.guide}
  hotkeys_config={stores.ui.hotkeys_config}
  on_close={() => void action_registry.execute(ACTION_IDS.help_close)}
/>

<VimNavCheatsheet
  open={stores.vim_nav.cheatsheet_open}
  on_open_change={(open) => {
    if (!open) stores.vim_nav.cheatsheet_open = false;
  }}
/>

<MissingLinkedSourceDialog />

<TrustedHtmlDialog />
<IweConfigDialog />

<HotkeyRecorderDialog
  open={stores.ui.hotkey_recorder.open}
  action_id={stores.ui.hotkey_recorder.action_id}
  current_key={stores.ui.hotkey_recorder.current_key}
  pending_key={stores.ui.hotkey_recorder.pending_key}
  conflict={stores.ui.hotkey_recorder.conflict}
  error={stores.ui.hotkey_recorder.error}
  on_record={(key: string) => {
    const recorder = stores.ui.hotkey_recorder;
    if (recorder.action_id) {
      void action_registry.execute(ACTION_IDS.hotkey_set_binding, {
        action_id: recorder.action_id,
        key,
      });
    }
  }}
  on_save={() => {
    const recorder = stores.ui.hotkey_recorder;
    if (recorder.action_id && recorder.pending_key) {
      void action_registry.execute(ACTION_IDS.hotkey_set_binding, {
        action_id: recorder.action_id,
        key: recorder.pending_key,
        force: true,
      });
    }
  }}
  on_cancel={() => void action_registry.execute(ACTION_IDS.hotkey_close_editor)}
/>
