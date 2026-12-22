<script lang="ts">
  import { onMount } from "svelte";
  import AppShellDialogs from "$lib/app/bootstrap/ui/app_shell_dialogs.svelte";
  import WorkspaceLayout from "$lib/app/bootstrap/ui/workspace_layout.svelte";
  import {
    CustomTitleBar,
    MacosDragStrip,
    is_mac,
    is_tauri,
    should_use_custom_window_chrome,
  } from "$lib/features/window";
  import TitleBarControls from "$lib/app/bootstrap/ui/title_bar_controls.svelte";
  import { VaultLauncher } from "$lib/features/vault";
  import { SettingsTab } from "$lib/features/settings";
  import { SETTINGS_TAB_ID } from "$lib/features/tab";
  import { Button } from "$lib/components/ui/button";
  import { ArrowLeft } from "@lucide/svelte";
  import { use_keyboard_shortcuts } from "$lib/hooks/use_keyboard_shortcuts.svelte";
  import { use_external_links } from "$lib/hooks/use_external_links.svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import LiveRegion from "$lib/shared/a11y/live_region.svelte";
  import { ACTION_IDS } from "$lib/app";
  import type { VaultId } from "$lib/shared/types/ids";

  type Props = {
    hide_choose_vault_button?: boolean;
  };

  let { hide_choose_vault_button = false }: Props = $props();

  const { stores, action_registry } = use_app_context();

  const external_links = use_external_links({
    open_url: (url) => action_registry.execute(ACTION_IDS.shell_open_url, url),
  });

  const has_vault = $derived(stores.vault.vault !== null);
  const settings_open = $derived(
    stores.tab.tabs.some((tab) => tab.kind === "settings"),
  );
  const omnibar_open = $derived(stores.ui.omnibar.open);

  const is_mac_desktop = is_tauri() && is_mac();
  const show_mac_drag_strip = is_mac_desktop;

  const show_custom_title_bar = should_use_custom_window_chrome();

  $effect(() => {
    document.body.classList.toggle("custom-title-bar", show_custom_title_bar);
    return () => document.body.classList.remove("custom-title-bar");
  });

  $effect(() => {
    document.body.classList.toggle("macos-drag-strip", show_mac_drag_strip);
    return () => document.body.classList.remove("macos-drag-strip");
  });

  const any_blocking_dialog_open = $derived(
    stores.ui.system_dialog_open ||
      stores.ui.change_vault.open ||
      stores.ui.change_vault.confirm_discard_open ||
      stores.ui.folder_open_choice !== null ||
      stores.ui.file_dialog.mode !== null ||
      stores.ui.rename_note_dialog.open ||
      stores.ui.save_note_dialog.open ||
      stores.ui.create_folder_dialog.open ||
      stores.ui.rename_folder_dialog.open ||
      stores.ui.image_paste_dialog.open ||
      stores.ui.tab_close_confirm.open ||
      stores.ui.discard_changes_dialog.open ||
      stores.ui.help_dialog.open ||
      stores.ui.welcome_dialog.open ||
      stores.ui.create_canvas_dialog.open ||
      stores.vim_nav.cheatsheet_open,
  );

  const vault_selection_loading = $derived(
    stores.ui.startup.status === "loading" || stores.ui.change_vault.is_loading,
  );

  const keyboard = use_keyboard_shortcuts({
    hotkeys_config: () => stores.ui.hotkeys_config,
    is_enabled: () => has_vault,
    is_blocked: () => any_blocking_dialog_open || omnibar_open,
    is_omnibar_open: () => omnibar_open,
    is_hotkey_recorder_open: () => stores.ui.hotkey_recorder.open,
    is_vault_switcher_open: () => stores.ui.change_vault.open,
    is_terminal_focused: () => stores.terminal.focused,
    has_tabs: () => stores.tab.has_tabs,
    can_undo_delete: () => stores.notes.deleted_items.length > 0,
    vim_nav_enabled: () => stores.ui.editor_settings.vim_nav_enabled,
    vim_nav_store: () => stores.vim_nav,
    action_registry,
    on_close_vault_switcher: () => {
      void action_registry.execute(ACTION_IDS.vault_close_change);
    },
    on_select_pinned_vault: (slot) => {
      void action_registry.execute(ACTION_IDS.vault_select_pinned_slot, slot);
    },
    on_switch_to_tab: (index) => {
      void action_registry.execute(ACTION_IDS.tab_activate_by_index, index);
    },
    on_undo_delete: () => {
      void action_registry.execute(ACTION_IDS.note_undo_delete);
    },
  });

  function handle_choose_vault_dir() {
    void action_registry.execute(ACTION_IDS.vault_choose);
  }

  function handle_select_vault(vault_id: VaultId) {
    void action_registry.execute(ACTION_IDS.vault_select, vault_id);
  }

  onMount(() => {
    void action_registry.execute(ACTION_IDS.app_mounted);
  });
</script>

<CustomTitleBar>
  {#if has_vault}<TitleBarControls />{/if}
</CustomTitleBar>

{#if show_mac_drag_strip}
  <MacosDragStrip>
    {#if has_vault}<TitleBarControls />{/if}
  </MacosDragStrip>
{/if}

{#if !has_vault && settings_open}
  <main class="LauncherSettings">
    <div class="LauncherSettings__header">
      <Button
        variant="ghost"
        size="sm"
        data-testid="launcher-settings-back"
        onclick={() =>
          void action_registry.execute(ACTION_IDS.tab_close, SETTINGS_TAB_ID)}
      >
        <ArrowLeft />
        Back
      </Button>
      <p class="LauncherSettings__note">
        No vault is open. Settings marked “Vault” are not saved here.
      </p>
    </div>
    <div class="LauncherSettings__body"><SettingsTab /></div>
  </main>
{:else if !has_vault}
  <VaultLauncher
    recent_vaults={stores.vault.recent_vaults}
    pinned_vault_ids={stores.vault.pinned_vault_ids}
    is_loading={vault_selection_loading}
    error={stores.ui.startup.error ?? stores.ui.change_vault.error}
    app_version={__APP_VERSION__}
    on_choose_vault_dir={handle_choose_vault_dir}
    on_create_vault={() => {
      void action_registry.execute(ACTION_IDS.vault_create);
    }}
    on_select_vault={handle_select_vault}
    on_toggle_pin_vault={(vault_id) => {
      void action_registry.execute(ACTION_IDS.vault_toggle_pin, vault_id);
    }}
    on_remove_vault={(vault_id) => {
      void action_registry.execute(
        ACTION_IDS.vault_remove_from_registry,
        vault_id,
      );
    }}
    on_open_settings={() => {
      void action_registry.execute(ACTION_IDS.settings_open);
    }}
    on_open_help={() => {
      void action_registry.execute(ACTION_IDS.help_open);
    }}
  />
{:else}
  <main>
    <WorkspaceLayout />
  </main>
{/if}

<AppShellDialogs {hide_choose_vault_button} />

<LiveRegion />

<svelte:window
  onclick={external_links.handle_click}
  onkeydowncapture={keyboard.handle_keydown_capture}
  onkeydown={keyboard.handle_keydown}
/>

<style>
  .LauncherSettings {
    display: flex;
    flex-direction: column;
    height: 100dvh;
    background-color: var(--background);
  }

  :global(body.custom-title-bar) .LauncherSettings {
    padding-block-start: var(--size-titlebar);
  }

  :global(body.macos-drag-strip) .LauncherSettings {
    padding-block-start: var(--macos-drag-strip-height);
  }

  .LauncherSettings__header {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    padding: var(--space-2) var(--space-4);
    border-bottom: 1px solid var(--border);
  }

  .LauncherSettings__note {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }

  .LauncherSettings__body {
    flex: 1;
    min-height: 0;
  }
</style>
