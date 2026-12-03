<script lang="ts">
  import { tick, untrack } from "svelte";
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import KbdHint from "$lib/components/ui/kbd_hint.svelte";
  import ListKeyHints from "$lib/components/ui/list_key_hints.svelte";
  import SettingsIcon from "@lucide/svelte/icons/settings";
  import PaletteIcon from "@lucide/svelte/icons/palette";
  import SparklesIcon from "@lucide/svelte/icons/sparkles";
  import TypeIcon from "@lucide/svelte/icons/type";
  import FolderIcon from "@lucide/svelte/icons/folder";
  import GitBranchIcon from "@lucide/svelte/icons/git-branch";
  import TerminalIcon from "@lucide/svelte/icons/terminal";
  import NetworkIcon from "@lucide/svelte/icons/network";
  import KeyboardIcon from "@lucide/svelte/icons/keyboard";
  import WrenchIcon from "@lucide/svelte/icons/wrench";
  import SearchIcon from "@lucide/svelte/icons/search";
  import type { ToolInfo } from "$lib/features/toolchain";
  import type { AiCliProbe } from "$lib/features/ai";
  import { toast } from "$lib/shared/ui/toast";
  import type { AssistantPermissionPort } from "$lib/features/assistant";
  import type { StorageStats } from "$lib/features/settings/ports";
  import { HotkeysPanel } from "$lib/features/hotkey";
  import { SmartLinksSettings } from "$lib/features/smart_links";
  import { McpSettings } from "$lib/features/mcp";
  import ThemeSettings from "$lib/features/settings/ui/theme_settings.svelte";
  import IgnoredFoldersInput from "$lib/features/settings/ui/ignored_folders_input.svelte";
  import SidebarViewsPicker from "$lib/features/settings/ui/sidebar_views_picker.svelte";
  import SettingsGroupView from "$lib/features/settings/ui/settings_group_view.svelte";
  import SettingsRow from "$lib/features/settings/ui/rows/settings_row.svelte";
  import AiProvidersSlot from "$lib/features/settings/ui/slots/ai_providers_slot.svelte";
  import AiInlineCommandsSlot from "$lib/features/settings/ui/slots/ai_inline_commands_slot.svelte";
  import AiQuestionRecipesSlot from "$lib/features/settings/ui/slots/ai_question_recipes_slot.svelte";
  import AiPermissionGrantsSlot from "$lib/features/settings/ui/slots/ai_permission_grants_slot.svelte";
  import GitRemoteSlot from "$lib/features/settings/ui/slots/git_remote_slot.svelte";
  import InstalledToolsSlot from "$lib/features/settings/ui/slots/installed_tools_slot.svelte";
  import LspConfigFileSlot from "$lib/features/settings/ui/slots/lsp_config_file_slot.svelte";
  import StorageActionSlot from "$lib/features/settings/ui/slots/storage_action_slot.svelte";
  import type {
    EditorSettings,
    SettingsCategory,
  } from "$lib/shared/types/editor_settings";
  import type {
    IweConfigStatus,
    LspProviderConfigStatus,
  } from "$lib/features/markdown_lsp";
  import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
  import type { Theme, ColorSchemePreference } from "$lib/shared/types/theme";
  import type { HotkeyConfig, HotkeyBinding } from "$lib/features/hotkey";
  import type { DynamicSidebarView } from "$lib/app";
  import {
    SETTINGS_GROUPS,
    find_setting,
    is_vault_scoped,
    search_settings_catalog,
    setting_location,
  } from "$lib/features/settings/domain/settings_catalog";
  import type {
    CatalogSetting,
    SettingEntry,
    SettingKey,
    SettingsSlotId,
  } from "$lib/features/settings/domain/settings_schema";
  import { draggable } from "$lib/shared/utils/draggable";
  import { resizable_element } from "$lib/shared/utils/resizable_element";
  import { is_mod_enter, submit_keydown } from "$lib/shared/utils/keyboard";
  import { is_mac } from "$lib/features/window";

  type Props = {
    open: boolean;
    editor_settings: EditorSettings;
    folder_paths: string[];
    git_enabled: boolean;
    git_remote_url: string;
    active_category: SettingsCategory;
    focus_setting_id: string | null;
    is_saving: boolean;
    has_unsaved_changes: boolean;
    error: string | null;
    hotkeys_config: HotkeyConfig;
    user_themes: Theme[];
    active_theme: Theme;
    sidebar_dynamic_views?: DynamicSidebarView[];
    on_update_settings: (settings: EditorSettings) => void;
    on_git_remote_url_change: (url: string) => void;
    on_category_change: (category: SettingsCategory) => void;
    on_save: () => void;
    on_close: () => void;
    on_hotkey_edit: (binding: HotkeyBinding) => void;
    on_hotkey_clear: (action_id: string) => void;
    on_hotkey_reset_single: (action_id: string) => void;
    on_hotkey_reset_all: () => void;
    on_theme_switch: (theme_id: string) => void;
    on_theme_create: (name: string, base: Theme) => void;
    on_theme_duplicate: (theme_id: string) => void;
    on_theme_rename: (id: string, name: string) => void;
    on_theme_delete: (theme_id: string) => void;
    on_theme_update: (theme: Theme) => void;
    color_scheme_preference: ColorSchemePreference;
    system_light_theme_id: string;
    system_dark_theme_id: string;
    on_theme_set_color_scheme_preference: (pref: ColorSchemePreference) => void;
    on_theme_set_system_themes: (args: {
      light_id?: string;
      dark_id?: string;
    }) => void;
    iwe_config_status: IweConfigStatus | null;
    on_iwe_open_config: () => void;
    on_iwe_reset_config: () => void;
    lsp_config_status: LspProviderConfigStatus | null;
    on_lsp_open_config: () => void;
    on_lsp_reset_config: () => void;
    permissions: AssistantPermissionPort;
    storage_stats: StorageStats | null;
    storage_loading: boolean;
    on_refresh_storage_stats: () => void;
    on_cleanup_orphaned_dbs: () => void;
    on_clear_embedding_cache: () => void;
    on_purge_asset_caches: () => void;
    on_reindex_vault: () => void;
    on_rebuild_embeddings: () => void;
    is_reindexing: boolean;
    is_rebuilding_embeddings: boolean;
    toolchain_tools: ToolInfo[];
    on_toolchain_install: (tool_id: string) => void;
    on_toolchain_uninstall: (tool_id: string) => void;
    on_ai_provider_detect: (config: AiProviderConfig) => Promise<AiCliProbe>;
    on_ai_provider_test: (config: AiProviderConfig) => Promise<string>;
    on_ai_key_set: (provider_id: string, key: string) => Promise<void>;
    on_ai_key_clear: (provider_id: string) => Promise<void>;
    on_ai_key_hint: (provider_id: string) => Promise<string | null>;
  };

  let {
    open,
    editor_settings,
    folder_paths,
    git_enabled,
    git_remote_url,
    active_category,
    focus_setting_id,
    is_saving,
    has_unsaved_changes,
    error,
    hotkeys_config,
    user_themes,
    active_theme,
    sidebar_dynamic_views = [],
    on_update_settings,
    on_git_remote_url_change,
    on_category_change,
    on_save,
    on_close,
    on_hotkey_edit,
    on_hotkey_clear,
    on_hotkey_reset_single,
    on_hotkey_reset_all,
    on_theme_switch,
    on_theme_create,
    on_theme_duplicate,
    on_theme_rename,
    on_theme_delete,
    on_theme_update,
    color_scheme_preference,
    system_light_theme_id,
    system_dark_theme_id,
    on_theme_set_color_scheme_preference,
    on_theme_set_system_themes,
    iwe_config_status,
    on_iwe_open_config,
    on_iwe_reset_config,
    lsp_config_status,
    on_lsp_open_config,
    on_lsp_reset_config,
    permissions,
    storage_stats,
    storage_loading,
    on_refresh_storage_stats,
    on_cleanup_orphaned_dbs,
    on_clear_embedding_cache,
    on_purge_asset_caches,
    on_reindex_vault,
    on_rebuild_embeddings,
    is_reindexing,
    is_rebuilding_embeddings,
    toolchain_tools,
    on_toolchain_install,
    on_toolchain_uninstall,
    on_ai_provider_detect,
    on_ai_provider_test,
    on_ai_key_set,
    on_ai_key_clear,
    on_ai_key_hint,
  }: Props = $props();

  const MAX_SEARCH_RESULTS = 40;
  const HIGHLIGHT_DURATION_MS = 2400;

  const group_icons: Record<SettingsCategory, typeof PaletteIcon> = {
    general: SettingsIcon,
    appearance: PaletteIcon,
    editor: TypeIcon,
    files: FolderIcon,
    links: NetworkIcon,
    ai: SparklesIcon,
    keyboard: KeyboardIcon,
    git: GitBranchIcon,
    terminal: TerminalIcon,
    tools: WrenchIcon,
  };

  // A group stays mounted once visited, so drafts inside its bespoke editors
  // (a half-typed API key, an unsaved provider) survive a search or a look at
  // another group. Closing the dialog drops them.
  let visited_group_ids = $state<SettingsCategory[]>([]);
  const visited_groups = $derived(
    SETTINGS_GROUPS.filter((group) => visited_group_ids.includes(group.id)),
  );

  $effect(() => {
    if (!open) {
      visited_group_ids = [];
      return;
    }
    const current = active_category;
    untrack(() => {
      if (!visited_group_ids.includes(current)) {
        visited_group_ids = [...visited_group_ids, current];
      }
    });
  });

  function update(key: SettingKey, value: unknown) {
    if (key === "vim_nav_enabled" && value === true) {
      toast.info("Vim navigation enabled — press ? for shortcuts");
    }
    on_update_settings({ ...editor_settings, [key]: value });
  }

  let dialog_element = $state<HTMLElement | null>(null);
  let content_element = $state<HTMLElement | null>(null);
  let search_input = $state<HTMLInputElement | null>(null);
  let search_query = $state("");
  let selected_hit_index = $state(0);
  let highlighted_id = $state<string | null>(null);
  let highlight_timer: ReturnType<typeof setTimeout> | undefined;

  const is_searching = $derived(search_query.trim().length > 0);
  const search_hits = $derived(
    search_settings_catalog(search_query).slice(0, MAX_SEARCH_RESULTS),
  );

  function set_search_query(value: string) {
    search_query = value;
    selected_hit_index = 0;
  }

  async function reveal_setting(setting: CatalogSetting) {
    set_search_query("");
    on_category_change(setting.group);
    highlighted_id = setting.id;
    await tick();
    content_element
      ?.querySelector(`[data-setting-id="${setting.id}"]`)
      ?.scrollIntoView({ block: "center" });
    clearTimeout(highlight_timer);
    highlight_timer = setTimeout(() => {
      highlighted_id = null;
    }, HIGHLIGHT_DURATION_MS);
  }

  function move_selection(delta: number) {
    if (search_hits.length === 0) return;
    selected_hit_index =
      (selected_hit_index + delta + search_hits.length) % search_hits.length;
  }

  function handle_search_keydown(event: KeyboardEvent) {
    if (event.isComposing || !is_searching) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      move_selection(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const hit = search_hits[selected_hit_index];
      if (hit) void reveal_setting(hit.setting);
    }
  }

  const submit_on_enter = submit_keydown(
    () => {
      on_save();
    },
    () => has_unsaved_changes && !is_saving,
  );

  function is_find_shortcut(event: KeyboardEvent): boolean {
    const mod = is_mac() ? event.metaKey : event.ctrlKey;
    return mod && !event.altKey && event.key.toLowerCase() === "f";
  }

  function is_inside_bespoke_editor(event: KeyboardEvent): boolean {
    return (
      event.target instanceof Element &&
      event.target.closest("[data-setting-slot]") !== null
    );
  }

  function handle_dialog_keydown(event: KeyboardEvent) {
    if (is_find_shortcut(event)) {
      event.preventDefault();
      search_input?.focus();
      search_input?.select();
      return;
    }
    if (is_inside_bespoke_editor(event) && !is_mod_enter(event)) return;
    submit_on_enter(event);
  }

  let revealed_focus_id: string | null = null;

  $effect(() => {
    if (!open) {
      revealed_focus_id = null;
      return;
    }
    if (!focus_setting_id || focus_setting_id === revealed_focus_id) return;
    revealed_focus_id = focus_setting_id;
    const setting = find_setting(focus_setting_id);
    if (setting) void reveal_setting(setting);
  });

  $effect(() => {
    return () => {
      clearTimeout(highlight_timer);
    };
  });

  function reset_drag_styles() {
    if (!dialog_element) return;
    dialog_element.style.left = "";
    dialog_element.style.top = "";
    dialog_element.style.width = "";
    dialog_element.style.height = "";
    dialog_element.style.maxWidth = "";
    dialog_element.style.maxHeight = "";
    dialog_element.style.transform = "";
    dialog_element.style.translate = "";
    dialog_element.style.transition = "";
    dialog_element.style.cursor = "";
  }

  function request_close() {
    if (is_saving) return;
    reset_drag_styles();
    on_close();
  }

  $effect(() => {
    if (!dialog_element) return;

    const element = dialog_element;
    const drag_action = draggable(element, {
      handle_selector: ".SettingsDialog__drag-handle",
    });
    const resize_action = resizable_element(element, {
      min_width: 550,
      min_height: 320,
      max_width: window.innerWidth - 40,
      max_height: window.innerHeight - 40,
    });

    return () => {
      drag_action.destroy();
      resize_action.destroy();
    };
  });

  $effect(() => {
    if (!open) {
      reset_drag_styles();
      search_query = "";
    }
  });
</script>

{#snippet slot_content(setting: SettingEntry, slot_id: SettingsSlotId)}
  {#if slot_id === "theme"}
    <ThemeSettings
      {user_themes}
      {active_theme}
      {color_scheme_preference}
      {system_light_theme_id}
      {system_dark_theme_id}
      on_switch={on_theme_switch}
      on_create={on_theme_create}
      on_duplicate={on_theme_duplicate}
      on_rename={on_theme_rename}
      on_delete={on_theme_delete}
      on_update={on_theme_update}
      on_set_color_scheme_preference={on_theme_set_color_scheme_preference}
      on_set_system_themes={on_theme_set_system_themes}
    />
  {:else if slot_id === "sidebar_views"}
    <SettingsRow label={setting.label} vault_scoped={is_vault_scoped(setting)}>
      {#snippet description()}{setting.description}{/snippet}
    </SettingsRow>
    <SidebarViewsPicker
      config={editor_settings.sidebar_views_config}
      dynamic_views={sidebar_dynamic_views}
      on_change={(next) => {
        update("sidebar_views_config", next);
      }}
    />
  {:else if slot_id === "ignored_folders"}
    <SettingsRow
      label={setting.label}
      vault_scoped={is_vault_scoped(setting)}
      layout="top_aligned"
    >
      {#snippet description()}
        One vault-relative folder per line. These are combined with
        <code>.vaultignore</code> and <code>.gitignore</code>.
      {/snippet}
      <IgnoredFoldersInput
        value={editor_settings.ignored_folders}
        {folder_paths}
        on_change={(value) => {
          update("ignored_folders", value);
        }}
      />
    </SettingsRow>
  {:else if slot_id === "smart_link_rules"}
    <SmartLinksSettings />
  {:else if slot_id === "ai_providers"}
    <AiProvidersSlot
      {setting}
      {editor_settings}
      on_update={update}
      {on_ai_provider_detect}
      {on_ai_provider_test}
      {on_ai_key_set}
      {on_ai_key_clear}
      {on_ai_key_hint}
    />
  {:else if slot_id === "ai_inline_commands"}
    <AiInlineCommandsSlot {setting} {editor_settings} on_update={update} />
  {:else if slot_id === "ai_question_recipes"}
    <AiQuestionRecipesSlot {setting} {editor_settings} on_update={update} />
  {:else if slot_id === "ai_permission_grants"}
    <AiPermissionGrantsSlot {setting} {permissions} />
  {:else if slot_id === "mcp_server"}
    <McpSettings
      mcp_enabled={editor_settings.mcp_enabled}
      on_toggle_mcp={(enabled) => {
        update("mcp_enabled", enabled);
      }}
    />
  {:else if slot_id === "hotkeys"}
    <HotkeysPanel
      config={hotkeys_config}
      on_edit={on_hotkey_edit}
      on_clear={on_hotkey_clear}
      on_reset_single={on_hotkey_reset_single}
      on_reset_all={on_hotkey_reset_all}
    />
  {:else if slot_id === "git_remote_url"}
    <GitRemoteSlot
      {setting}
      {git_enabled}
      {git_remote_url}
      {on_git_remote_url_change}
    />
  {:else if slot_id === "installed_tools"}
    <InstalledToolsSlot
      {toolchain_tools}
      {on_toolchain_install}
      {on_toolchain_uninstall}
    />
  {:else if slot_id === "lsp_config_file"}
    <LspConfigFileSlot
      {setting}
      {lsp_config_status}
      {on_lsp_open_config}
      {on_lsp_reset_config}
    />
  {:else}
    <StorageActionSlot
      {setting}
      action={slot_id}
      {storage_stats}
      {storage_loading}
      {is_reindexing}
      {is_rebuilding_embeddings}
      {on_refresh_storage_stats}
      {on_cleanup_orphaned_dbs}
      {on_clear_embedding_cache}
      {on_purge_asset_caches}
      {on_reindex_vault}
      {on_rebuild_embeddings}
    />
  {/if}
{/snippet}

<Dialog.Root
  {open}
  onOpenChange={(value: boolean) => {
    if (!value) {
      request_close();
    }
  }}
>
  <Dialog.Content
    bind:ref={dialog_element}
    class="SettingsDialog"
    onkeydown={handle_dialog_keydown}
    onOpenAutoFocus={(event: Event) => {
      event.preventDefault();
      search_input?.focus();
    }}
    onEscapeKeydown={(event: KeyboardEvent) => {
      if (!is_searching) return;
      event.preventDefault();
      set_search_query("");
    }}
  >
    <Dialog.Header class="sr-only">
      <Dialog.Title>Settings</Dialog.Title>
      <Dialog.Description>Customize your editor experience</Dialog.Description>
    </Dialog.Header>

    <div class="SettingsDialog__panels">
      <nav class="SettingsDialog__nav">
        <div class="SettingsDialog__nav-header SettingsDialog__drag-handle">
          Settings
        </div>
        <div class="SettingsDialog__search">
          <SearchIcon />
          <Input
            bind:ref={search_input}
            type="search"
            value={search_query}
            oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
              set_search_query(e.currentTarget.value);
            }}
            onkeydown={handle_search_keydown}
            placeholder="Search settings"
            aria-label="Search settings"
            class="h-8 pl-7"
          />
        </div>
        {#each SETTINGS_GROUPS as group (group.id)}
          {@const GroupIcon = group_icons[group.id]}
          <button
            class="SettingsDialog__nav-item"
            class:SettingsDialog__nav-item--selected={!is_searching &&
              active_category === group.id}
            onclick={() => {
              set_search_query("");
              on_category_change(group.id);
            }}
          >
            <GroupIcon />
            <span>{group.label}</span>
          </button>
        {/each}
      </nav>

      <div class="SettingsDialog__content" bind:this={content_element}>
        {#if is_searching}
          <h2 class="SettingsDialog__content-header">Search Results</h2>
          {#if search_hits.length === 0}
            <p class="SettingsDialog__description">
              No settings match "{search_query.trim()}".
            </p>
          {:else}
            <div class="SettingsDialog__results" role="listbox">
              {#each search_hits as hit, index (hit.setting.id)}
                <button
                  type="button"
                  role="option"
                  aria-selected={index === selected_hit_index}
                  class="SettingsDialog__result"
                  class:SettingsDialog__result--selected={index ===
                    selected_hit_index}
                  onmouseenter={() => {
                    selected_hit_index = index;
                  }}
                  onclick={() => void reveal_setting(hit.setting)}
                >
                  <span class="SettingsDialog__label">
                    {hit.setting.label}
                    {#if is_vault_scoped(hit.setting)}
                      <span
                        class="SettingsDialog__scope"
                        title="Saved with this vault only">Vault</span
                      >
                    {/if}
                  </span>
                  <span class="SettingsDialog__result-location"
                    >{setting_location(hit.setting)}</span
                  >
                  <span class="SettingsDialog__description"
                    >{hit.setting.description}</span
                  >
                </button>
              {/each}
            </div>
            <ListKeyHints />
          {/if}
        {/if}
        {#each visited_groups as group (group.id)}
          <div hidden={is_searching || group.id !== active_category}>
            <h2 class="SettingsDialog__content-header">{group.label}</h2>
            <p class="SettingsDialog__description SettingsDialog__scope-legend">
              Settings apply to every vault unless marked
              <span class="SettingsDialog__scope">Vault</span>.
            </p>
            <SettingsGroupView
              {group}
              settings={editor_settings}
              {highlighted_id}
              on_update={update}
              {slot_content}
            />
          </div>
        {/each}
      </div>
    </div>

    <Dialog.Footer class="SettingsDialog__footer">
      {#if error}
        <span class="text-destructive text-sm mr-auto">{error}</span>
      {/if}
      <Button
        variant="outline"
        class="transition-colors"
        onclick={request_close}
        disabled={is_saving}
      >
        Cancel
      </Button>
      <Button
        class="transition-colors"
        onclick={on_save}
        disabled={!has_unsaved_changes || is_saving}
      >
        {is_saving
          ? "Saving..."
          : has_unsaved_changes
            ? "Save Changes"
            : "Saved"}
        {#if has_unsaved_changes && !is_saving}
          <KbdHint />
        {/if}
      </Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>

<style>
  :global(.SettingsDialog) {
    max-width: 60rem;
    width: 50rem;
    height: 80vh;
    max-height: 80vh;
    display: flex;
    flex-direction: column;
    padding: 0;
    gap: 0;
    overflow: hidden;
  }

  .SettingsDialog__panels {
    display: flex;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .SettingsDialog__nav {
    display: flex;
    flex-direction: column;
    width: 12rem;
    min-width: 12rem;
    padding: var(--space-3);
    gap: var(--space-0-5);
    border-inline-end: 1px solid var(--border);
    overflow-y: auto;
  }

  .SettingsDialog__nav-header {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--foreground);
    padding: var(--space-2) var(--space-2) var(--space-3);
    user-select: none;
  }

  .SettingsDialog__drag-handle {
    cursor: grab;
  }

  .SettingsDialog__nav-item {
    display: flex;
    align-items: center;
    gap: var(--space-2-5);
    width: 100%;
    min-height: var(--size-touch);
    padding: 0 var(--space-2);
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    color: var(--muted-foreground);
    font-size: var(--text-sm);
    font-weight: 500;
    transition:
      background-color var(--duration-fast) var(--ease-default),
      color var(--duration-fast) var(--ease-default);
  }

  .SettingsDialog__nav-item:hover {
    background-color: var(--muted);
    color: var(--foreground);
  }

  .SettingsDialog__nav-item--selected {
    background-color: var(--interactive-bg);
    color: var(--interactive);
  }

  .SettingsDialog__nav-item--selected:hover {
    background-color: var(--interactive-bg-hover);
    color: var(--interactive);
  }

  .SettingsDialog__nav-item :global(svg) {
    width: var(--size-icon);
    height: var(--size-icon);
    flex-shrink: 0;
  }

  .SettingsDialog__content {
    flex: 1;
    padding: var(--space-6);
    overflow-y: auto;
    min-height: 0;
  }

  .SettingsDialog__content-header {
    font-size: var(--text-lg);
    font-weight: 600;
    color: var(--foreground);
    margin-bottom: var(--space-6);
  }

  :global(.SettingsDialog__section-content) {
    display: flex;
    flex-direction: column;
    gap: var(--space-5);
  }

  :global(.SettingsDialog__row) {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-4);
  }

  :global(.SettingsDialog__row--top-aligned) {
    align-items: flex-start;
  }

  :global(.SettingsDialog__row--column) {
    flex-direction: column;
    align-items: stretch;
  }

  :global(.SettingsDialog__label) {
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--foreground);
  }

  :global(.SettingsDialog__label-group) {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
  }

  :global(.SettingsDialog__description) {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    line-height: 1.4;
  }

  :global(.SettingsDialog__reset) {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 1.75rem;
    height: 1.75rem;
    border: none;
    border-radius: var(--radius-sm);
    background: transparent;
    color: var(--muted-foreground);
    transition:
      background-color var(--duration-fast) var(--ease-default),
      color var(--duration-fast) var(--ease-default);
  }

  :global(.SettingsDialog__reset:hover:not(:disabled)) {
    background: var(--muted);
    color: var(--foreground);
  }

  :global(.SettingsDialog__reset:disabled) {
    opacity: 0.4;
    cursor: not-allowed;
  }

  :global(.SettingsDialog__reset) :global(svg) {
    width: 0.9rem;
    height: 0.9rem;
  }

  :global(.SettingsDialog__footer) {
    padding: var(--space-3) var(--space-6);
    border-top: 1px solid var(--border);
  }

  :global(.SettingsDialog__section-divider) {
    border-top: 1px solid var(--border);
    margin-block: var(--space-4);
  }

  :global(.SettingsDialog__section-subheader) {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--foreground);
    margin-block-end: var(--space-3);
  }

  .SettingsDialog__search {
    position: relative;
    margin-bottom: var(--space-2);
  }

  .SettingsDialog__search :global(svg) {
    position: absolute;
    inset-inline-start: var(--space-2);
    top: 50%;
    width: 0.9rem;
    height: 0.9rem;
    transform: translateY(-50%);
    color: var(--muted-foreground);
    pointer-events: none;
  }

  .SettingsDialog__scope-legend {
    margin-top: calc(-1 * var(--space-4));
    margin-bottom: var(--space-5);
  }

  .SettingsDialog__results {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
  }

  .SettingsDialog__result {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
    padding: var(--space-2) var(--space-3);
    border: none;
    border-radius: var(--radius-md);
    background: transparent;
    text-align: start;
  }

  .SettingsDialog__result--selected {
    background-color: var(--interactive-bg);
  }

  .SettingsDialog__result-location {
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--interactive);
  }

  :global(.SettingsDialog__scope) {
    margin-inline-start: var(--space-1);
    padding: 0 var(--space-1);
    border: 1px solid var(--border);
    border-radius: var(--radius-sm);
    font-size: var(--text-xs);
    font-weight: 500;
    color: var(--muted-foreground);
  }

  :global(.SettingsDialog__hint) {
    display: block;
    font-style: italic;
  }

  :global(.SettingsDialog__entry) {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
    border-radius: var(--radius-md);
    transition: background-color var(--duration-fast) var(--ease-default);
  }

  :global(.SettingsDialog__entry--highlighted) {
    background-color: var(--interactive-bg);
    box-shadow: 0 0 0 var(--space-2) var(--interactive-bg);
  }
</style>
