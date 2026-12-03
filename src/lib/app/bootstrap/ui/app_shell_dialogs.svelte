<script lang="ts">
  import {
    VaultDialog,
    VaultDashboardDialog,
    ConfirmVaultSwitchDialog,
    ConfirmCrossVaultOpenDialog,
  } from "$lib/features/vault";
  import {
    DeleteNoteDialog,
    RenameNoteDialog,
    SaveNoteDialog,
    ImagePasteDialog,
  } from "$lib/features/note";
  import {
    DeleteFolderDialog,
    RenameFolderDialog,
    CreateFolderDialog,
    FiletreeMoveConflictDialog,
  } from "$lib/features/folder";
  import { SaveCanvasDialog } from "$lib/features/canvas";
  import { ClipWebPageDialog } from "$lib/features/clip";
  import type { ClipFormats } from "$lib/features/clip";
  import { SettingsDialog } from "$lib/features/settings";
  import { Omnibar, type OmnibarAskStatus } from "$lib/features/search";
  import { TabCloseConfirmDialog } from "$lib/features/tab";
  import {
    VersionHistoryDialog,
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
  import type { PdfExportOptions } from "$lib/shared/types/pdf_export";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import SidebarViewSwitcher from "$lib/app/bootstrap/ui/sidebar_view_switcher.svelte";
  import { ACTION_IDS, combined_sidebar_view_registry } from "$lib/app";
  // STT removed — archived on archive/stt-main
  // import type { DownloadProgress } from "$lib/features/stt";
  import type { StorageStats } from "$lib/features/settings";
  import type { ToolInfo } from "$lib/features/toolchain";
  import { format_bytes } from "$lib/shared/utils/format_bytes";
  import { toast } from "$lib/shared/ui/toast";
  import type { OmnibarItem } from "$lib/shared/types/search";
  import type {
    OmnibarScope,
    OmnibarFileTypeFilter,
    OmnibarKindFilter,
    OmnibarSortMode,
  } from "$lib/shared/types/search";
  import type {
    EditorSettings,
    SettingsCategory,
  } from "$lib/shared/types/editor_settings";
  import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
  import type { VaultId } from "$lib/shared/types/ids";
  import type { HotkeyBinding, HotkeyOverride } from "$lib/features/hotkey";
  import type { Theme, ColorSchemePreference } from "$lib/shared/types/theme";
  import type {
    IweConfigStatus,
    LspProviderConfigStatus,
  } from "$lib/features/markdown_lsp";

  type Props = {
    hide_choose_vault_button?: boolean;
  };

  let { hide_choose_vault_button = false }: Props = $props();

  const { stores, action_registry, ports, services, omnibar_ask } =
    use_app_context();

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

  const has_vault = $derived(stores.vault.vault !== null);
  const is_vault_mode = $derived(stores.vault.is_vault_mode);

  const ai_configured = $derived(
    stores.ui.settings_dialog.current_settings.ai_enabled &&
      stores.ui.settings_dialog.current_settings.ai_providers.length > 0,
  );

  const vault_dashboard_open = $derived(
    is_vault_mode && stores.ui.vault_dashboard.open,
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

  const recent_notes_for_display = $derived(stores.notes.recent_notes);

  const has_multiple_vaults = $derived(stores.vault.recent_vaults.length > 1);

  const delete_note_error = $derived(stores.op.get("note.delete").error);
  const rename_note_error = $derived(stores.op.get("note.rename").error);
  const save_note_error = $derived(stores.op.get("note.save").error);
  const create_folder_error = $derived(stores.op.get("folder.create").error);
  const delete_folder_error = $derived(
    stores.op.get("folder.delete").error ??
      stores.op.get("folder.delete_stats").error,
  );
  const rename_folder_error = $derived(stores.op.get("folder.rename").error);
  const settings_error = $derived(
    stores.op.get("settings.save").error ??
      stores.op.get("settings.load").error,
  );
  const image_paste_error = $derived(stores.op.get("asset.write").error);

  // STT removed — archived on archive/stt-main
  // let stt_download_progress = $state<DownloadProgress | null>(null);
  // let stt_audio_devices = $state<
  //   { id: string; name: string; is_default: boolean }[]
  // >([]);

  let iwe_config_status: IweConfigStatus | null = $state(null);
  let iwe_fetch_seq = 0;

  async function fetch_iwe_config_status() {
    const seq = ++iwe_fetch_seq;
    const vault_id = stores.vault.vault?.id;
    if (!vault_id) {
      iwe_config_status = null;
      return;
    }
    try {
      const result = await ports.markdown_lsp.iwe_config_status(vault_id);
      if (seq !== iwe_fetch_seq) return;
      iwe_config_status = result;
    } catch {
      if (seq !== iwe_fetch_seq) return;
      iwe_config_status = null;
    }
  }

  let lsp_config_status: LspProviderConfigStatus | null = $state(null);
  let lsp_config_fetch_seq = 0;

  async function fetch_lsp_config_status() {
    const seq = ++lsp_config_fetch_seq;
    const vault_id = stores.vault.vault?.id;
    const provider =
      stores.ui.settings_dialog.current_settings.markdown_lsp_provider;
    if (!vault_id || !provider) {
      lsp_config_status = null;
      return;
    }
    try {
      const result = await ports.markdown_lsp.lsp_config_status(
        vault_id,
        provider,
      );
      if (seq !== lsp_config_fetch_seq) return;
      lsp_config_status = result;
    } catch {
      if (seq !== lsp_config_fetch_seq) return;
      lsp_config_status = null;
    }
  }

  let storage_stats: StorageStats | null = $state(null);
  let storage_loading = $state(false);

  async function fetch_storage_stats() {
    storage_loading = true;
    try {
      storage_stats = await ports.storage.get_storage_stats();
    } catch {
      storage_stats = null;
    } finally {
      storage_loading = false;
    }
  }

  const toolchain_tools: ToolInfo[] = $derived(
    [...stores.toolchain.tools.values()].sort((a, b) =>
      a.display_name.localeCompare(b.display_name),
    ),
  );

  $effect(() => {
    const is_open = stores.ui.settings_dialog.open;
    const provider =
      stores.ui.settings_dialog.current_settings.markdown_lsp_provider;
    if (is_open && provider === "iwes") {
      void fetch_iwe_config_status();
    }
    if (is_open && provider) {
      void fetch_lsp_config_status();
    }
  });

  $effect(() => {
    const is_open = stores.ui.settings_dialog.open;
    const category = stores.ui.settings_dialog.active_category;
    if (is_open && category === "storage") {
      void fetch_storage_stats();
    }
  });

  function hotkey_overrides_equal(
    a: HotkeyOverride[],
    b: HotkeyOverride[],
  ): boolean {
    if (a.length !== b.length) {
      return false;
    }
    return a.every((override, index) => {
      const other = b[index];
      return (
        other !== undefined &&
        override.action_id === other.action_id &&
        override.key === other.key
      );
    });
  }

  const settings_has_unsaved_changes = $derived.by(() => {
    const {
      has_unsaved_changes,
      git_remote_url,
      persisted_git_remote_url,
      hotkey_draft_overrides,
    } = stores.ui.settings_dialog;
    const git_remote_changed =
      git_remote_url.trim() !== persisted_git_remote_url.trim();
    const hotkey_changed = !hotkey_overrides_equal(
      hotkey_draft_overrides,
      stores.ui.hotkey_overrides,
    );
    return (
      has_unsaved_changes ||
      git_remote_changed ||
      hotkey_changed ||
      stores.ui.theme_has_draft
    );
  });

  const delete_folder_status = $derived.by(() => {
    const delete_op_state = stores.op.get("folder.delete").status;
    if (delete_op_state === "pending") return "deleting";
    if (delete_op_state === "error") return "error";

    const delete_stats_state = stores.op.get("folder.delete_stats").status;
    if (delete_stats_state === "pending") return "fetching_stats";
    if (delete_stats_state === "error") return "error";

    return stores.ui.delete_folder_dialog.status;
  });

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
      const recent_note = stores.notes.recent_notes[0];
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
  unsaved_note_label={stores.editor.open_note?.meta.title ?? null}
  error={stores.ui.change_vault.error}
  on_save_and_switch={() =>
    void action_registry.execute(ACTION_IDS.vault_confirm_save_change)}
  on_discard_and_switch={() =>
    void action_registry.execute(ACTION_IDS.vault_confirm_discard_change)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.vault_cancel_discard_change)}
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

<DeleteNoteDialog
  open={stores.ui.delete_note_dialog.open}
  note={stores.ui.delete_note_dialog.note}
  is_deleting={stores.op.is_pending("note.delete")}
  error={delete_note_error}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.note_confirm_delete)}
  on_cancel={() => void action_registry.execute(ACTION_IDS.note_cancel_delete)}
  on_retry={() => void action_registry.execute(ACTION_IDS.note_confirm_delete)}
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

<DeleteFolderDialog
  open={stores.ui.delete_folder_dialog.open}
  folder_path={stores.ui.delete_folder_dialog.folder_path}
  affected_note_count={stores.ui.delete_folder_dialog.affected_note_count}
  affected_folder_count={stores.ui.delete_folder_dialog.affected_folder_count}
  status={delete_folder_status}
  error={delete_folder_error}
  on_confirm={() =>
    void action_registry.execute(ACTION_IDS.folder_confirm_delete)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.folder_cancel_delete)}
  on_retry={() => void action_registry.execute(ACTION_IDS.folder_retry_delete)}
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

<FiletreeMoveConflictDialog
  open={stores.ui.filetree_move_conflict_dialog.open}
  target_folder={stores.ui.filetree_move_conflict_dialog.target_folder}
  conflicts={stores.ui.filetree_move_conflict_dialog.conflicts}
  on_overwrite={() =>
    void action_registry.execute(ACTION_IDS.filetree_confirm_move_overwrite)}
  on_skip={() =>
    void action_registry.execute(ACTION_IDS.filetree_skip_move_conflicts)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.filetree_cancel_move_conflicts)}
/>

<SaveNoteDialog
  open={stores.ui.save_note_dialog.open}
  new_path={stores.ui.save_note_dialog.new_path}
  folder_path={stores.ui.save_note_dialog.folder_path}
  folder_paths={stores.notes.folder_paths}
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
  folder_paths={stores.notes.folder_paths}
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

<SettingsDialog
  open={stores.ui.settings_dialog.open}
  editor_settings={stores.ui.settings_dialog.current_settings}
  sidebar_dynamic_views={stores.plugin.sidebar_views}
  folder_paths={stores.ui.settings_dialog.all_folder_paths}
  git_enabled={stores.git.enabled}
  git_remote_url={stores.ui.settings_dialog.git_remote_url}
  active_category={stores.ui.settings_dialog.active_category}
  is_saving={stores.op.is_pending("settings.save")}
  has_unsaved_changes={settings_has_unsaved_changes}
  error={settings_error}
  hotkeys_config={stores.ui.settings_dialog.hotkey_draft_config}
  user_themes={stores.ui.user_themes}
  active_theme={stores.ui.active_theme}
  on_update_settings={(settings: EditorSettings) =>
    void action_registry.execute(ACTION_IDS.settings_update, settings)}
  on_git_remote_url_change={(url: string) => {
    stores.ui.settings_dialog.git_remote_url = url;
  }}
  on_category_change={(category: SettingsCategory) => {
    stores.ui.settings_dialog.active_category = category;
  }}
  on_save={() => void action_registry.execute(ACTION_IDS.settings_save)}
  on_close={() => void action_registry.execute(ACTION_IDS.settings_close)}
  on_hotkey_edit={(binding: HotkeyBinding) =>
    void action_registry.execute(ACTION_IDS.hotkey_open_editor, {
      action_id: binding.action_id,
      current_key: binding.key,
      label: binding.label,
    })}
  on_hotkey_clear={(action_id: string) =>
    void action_registry.execute(ACTION_IDS.hotkey_clear_binding, action_id)}
  on_hotkey_reset_single={(action_id: string) =>
    void action_registry.execute(ACTION_IDS.hotkey_reset_single, action_id)}
  on_hotkey_reset_all={() =>
    void action_registry.execute(ACTION_IDS.hotkey_reset_all)}
  on_theme_switch={(id: string) =>
    void action_registry.execute(ACTION_IDS.theme_switch, id)}
  on_theme_create={(name: string, base: Theme) =>
    void action_registry.execute(ACTION_IDS.theme_create, { name, base })}
  on_theme_duplicate={(id: string) =>
    void action_registry.execute(ACTION_IDS.theme_duplicate, id)}
  on_theme_rename={(id: string, name: string) =>
    void action_registry.execute(ACTION_IDS.theme_rename, { id, name })}
  on_theme_delete={(id: string) =>
    void action_registry.execute(ACTION_IDS.theme_delete, id)}
  on_theme_update={(theme: Theme) =>
    void action_registry.execute(ACTION_IDS.theme_update, theme)}
  color_scheme_preference={stores.ui.color_scheme_preference}
  system_light_theme_id={stores.ui.system_light_theme_id}
  system_dark_theme_id={stores.ui.system_dark_theme_id}
  on_theme_set_color_scheme_preference={(pref: ColorSchemePreference) =>
    void action_registry.execute(
      ACTION_IDS.theme_set_color_scheme_preference,
      pref,
    )}
  on_theme_set_system_themes={(args: { light_id?: string; dark_id?: string }) =>
    void action_registry.execute(ACTION_IDS.theme_set_system_themes, args)}
  {toolchain_tools}
  on_toolchain_install={(id: string) =>
    void action_registry.execute(ACTION_IDS.toolchain_install, id)}
  on_toolchain_uninstall={(id: string) =>
    void action_registry.execute(ACTION_IDS.toolchain_uninstall, id)}
  on_ai_provider_detect={(config: AiProviderConfig) =>
    services.ai.detect(config)}
  on_ai_provider_test={(config: AiProviderConfig) =>
    services.ai.test_provider(config)}
  on_ai_key_set={(provider_id: string, key: string) =>
    services.ai.set_api_key(provider_id, key)}
  on_ai_key_clear={(provider_id: string) =>
    services.ai.delete_api_key(provider_id)}
  on_ai_key_hint={(provider_id: string) =>
    services.ai.get_api_key_hint(provider_id)}
  {iwe_config_status}
  on_iwe_open_config={() =>
    void action_registry.execute(ACTION_IDS.iwe_open_config)}
  on_iwe_reset_config={async () => {
    await action_registry.execute(ACTION_IDS.iwe_reset_config);
    void fetch_iwe_config_status();
  }}
  {lsp_config_status}
  on_lsp_open_config={() => {
    if (lsp_config_status?.exists && lsp_config_status.config_path) {
      void action_registry.execute(
        ACTION_IDS.shell_reveal_in_file_manager,
        lsp_config_status.config_path,
      );
    }
  }}
  on_lsp_reset_config={async () => {
    const provider =
      stores.ui.settings_dialog.current_settings.markdown_lsp_provider;
    if (!provider) return;
    const vault_id = stores.vault.vault?.id;
    if (!vault_id) return;
    try {
      await ports.markdown_lsp.lsp_config_reset(vault_id, provider);
    } catch {
      /* handled by service */
    }
    void fetch_lsp_config_status();
  }}
  permissions={ports.assistant_permissions}
  {storage_stats}
  {storage_loading}
  on_refresh_storage_stats={fetch_storage_stats}
  on_cleanup_orphaned_dbs={async () => {
    try {
      const freed = await ports.storage.cleanup_orphaned_dbs();
      toast.success(
        `Cleaned up orphaned databases (${format_bytes(freed)} freed)`,
      );
      void fetch_storage_stats();
    } catch (e) {
      toast.error(
        `Failed to clean up: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }}
  on_clear_embedding_cache={async () => {
    try {
      const freed = await ports.storage.clear_embedding_model_cache();
      toast.success(
        `Cleared embedding model cache (${format_bytes(freed)} freed)`,
      );
      void fetch_storage_stats();
    } catch (e) {
      toast.error(
        `Failed to clear cache: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }}
  on_purge_asset_caches={async () => {
    try {
      await ports.storage.purge_all_asset_caches();
      toast.success("Asset caches purged");
    } catch (e) {
      toast.error(
        `Failed to purge: ${e instanceof Error ? e.message : String(e)}`,
      );
    }
  }}
  on_reindex_vault={async () => {
    await action_registry.execute(ACTION_IDS.vault_reindex);
    void fetch_storage_stats();
  }}
  on_rebuild_embeddings={async () => {
    await action_registry.execute(ACTION_IDS.vault_rebuild_embeddings);
    void fetch_storage_stats();
  }}
  is_reindexing={stores.op.is_pending("vault.reindex") ||
    stores.search.index_progress.status === "indexing"}
  is_rebuilding_embeddings={stores.op.is_pending("vault.rebuild_embeddings") ||
    stores.search.embedding_progress.status === "embedding"}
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

<Omnibar
  open={stores.ui.omnibar.open}
  query={stores.ui.omnibar.query}
  selected_index={stores.ui.omnibar.selected_index}
  is_searching={stores.ui.omnibar.is_searching}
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
  }}
  recent_notes={recent_notes_for_display}
  recent_command_ids={stores.ui.recent_command_ids}
  hotkeys_config={stores.ui.hotkeys_config}
  plugin_commands={stores.plugin.commands}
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

<VersionHistoryDialog
  open={stores.ui.version_history_dialog.open}
  note_path={stores.ui.version_history_dialog.note_path}
  commits={stores.git.history}
  is_loading={stores.git.is_loading_history}
  has_more={stores.git.has_more_history}
  is_loading_more={stores.git.is_loading_more_history}
  is_restoring={stores.op.is_pending("git.restore")}
  selected_commit={stores.git.selected_commit}
  diff={stores.git.selected_diff}
  file_content={stores.git.selected_file_content}
  on_close={() => void action_registry.execute(ACTION_IDS.git_close_history)}
  on_select_commit={(commit) =>
    void action_registry.execute(ACTION_IDS.git_select_commit, commit)}
  on_load_more={() =>
    void action_registry.execute(ACTION_IDS.git_load_more_history)}
  on_restore={(commit) =>
    void action_registry.execute(ACTION_IDS.git_restore_version, commit)}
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
  open={stores.ui.welcome_dialog.open}
  hotkeys_config={stores.ui.hotkeys_config}
  {has_vault}
  {ai_configured}
  on_close={() => void action_registry.execute(ACTION_IDS.welcome_close)}
  on_choose_vault={() => void action_registry.execute(ACTION_IDS.vault_choose)}
  on_open_help={() => void action_registry.execute(ACTION_IDS.help_open)}
  on_open_settings={(category) =>
    void action_registry.execute(ACTION_IDS.settings_open, category)}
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
      const binding =
        stores.ui.settings_dialog.hotkey_draft_config.bindings.find(
          (b) => b.action_id === recorder.action_id,
        );
      void action_registry.execute(ACTION_IDS.hotkey_set_binding, {
        action_id: recorder.action_id,
        key,
        phase: binding?.phase ?? "capture",
      });
    }
  }}
  on_save={() => {
    const recorder = stores.ui.hotkey_recorder;
    if (recorder.action_id && recorder.pending_key) {
      const binding =
        stores.ui.settings_dialog.hotkey_draft_config.bindings.find(
          (b) => b.action_id === recorder.action_id,
        );
      void action_registry.execute(ACTION_IDS.hotkey_set_binding, {
        action_id: recorder.action_id,
        key: recorder.pending_key,
        phase: binding?.phase ?? "capture",
        force: true,
      });
    }
  }}
  on_cancel={() => void action_registry.execute(ACTION_IDS.hotkey_close_editor)}
/>
