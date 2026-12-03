<script lang="ts">
  import { onMount, untrack } from "svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import { SETTINGS_TAB_ID } from "$lib/features/tab";
  import type { ToolInfo } from "$lib/features/toolchain";
  import type { HotkeyBinding } from "$lib/features/hotkey";
  import type { LspProviderConfigStatus } from "$lib/features/markdown_lsp";
  import type { StorageStats } from "$lib/features/settings/ports";
  import SettingsView from "$lib/features/settings/ui/settings_view.svelte";
  import { format_bytes } from "$lib/shared/utils/format_bytes";
  import { toast } from "$lib/shared/ui/toast";
  import { toast_error } from "$lib/shared/ui/error_toast";
  import type {
    EditorSettings,
    SettingsCategory,
  } from "$lib/shared/types/editor_settings";
  import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
  import type { Theme, ColorSchemePreference } from "$lib/shared/types/theme";

  const { stores, action_registry, ports, services } = use_app_context();

  const settings_error = $derived(
    stores.op.get("settings.save").error ??
      stores.op.get("settings.load").error,
  );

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

  const settings_category = $derived(stores.ui.settings_dialog.active_category);
  const settings_lsp_provider = $derived(
    stores.ui.settings_dialog.current_settings.markdown_lsp_provider,
  );
  const active_vault_id = $derived(stores.vault.vault?.id);

  $effect(() => {
    void active_vault_id;
    if (settings_lsp_provider) {
      untrack(() => void fetch_lsp_config_status());
    }
  });

  $effect(() => {
    if (settings_category === "tools" || settings_category === "links") {
      untrack(() => void fetch_storage_stats());
    }
  });

  onMount(() => {
    if (stores.ui.settings_dialog.draft_loaded) return;
    void action_registry.execute(ACTION_IDS.settings_open);
  });
</script>

<SettingsView
  editor_settings={stores.ui.settings_dialog.current_settings}
  sidebar_dynamic_views={stores.plugin.sidebar_views}
  folder_paths={stores.ui.settings_dialog.all_folder_paths}
  git_enabled={stores.git.enabled}
  git_remote_url={stores.ui.settings_dialog.git_remote_url}
  active_category={stores.ui.settings_dialog.active_category}
  focus_setting_id={stores.ui.settings_dialog.focus_setting_id}
  is_saving={stores.op.is_pending("settings.save")}
  has_unsaved_changes={stores.ui.settings_draft_dirty}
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
  on_focus_setting_consumed={() => {
    stores.ui.settings_dialog.focus_setting_id = null;
  }}
  on_save={() => void action_registry.execute(ACTION_IDS.settings_save)}
  on_cancel={() =>
    void action_registry.execute(ACTION_IDS.tab_close, SETTINGS_TAB_ID)}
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
      toast_error("Couldn't clean up orphaned databases", e);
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
      toast_error("Couldn't clear the embedding model cache", e);
    }
  }}
  on_purge_asset_caches={async () => {
    try {
      await ports.storage.purge_all_asset_caches();
      toast.success("Asset caches purged");
    } catch (e) {
      toast_error("Couldn't purge asset caches", e);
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
