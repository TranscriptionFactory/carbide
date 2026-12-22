<script lang="ts">
  import * as Sidebar from "$lib/components/ui/sidebar/index.js";
  import * as Tooltip from "$lib/components/ui/tooltip/index.js";
  import { Button } from "$lib/components/ui/button";
  import { VaultSwitcherDropdown } from "$lib/features/vault";
  import { VAULT_HEADER_VIEWS } from "$lib/app/bootstrap/ui/workbench_view_components";
  import WorkbenchViewStack from "$lib/app/bootstrap/ui/workbench_view_stack.svelte";
  import ViewLocationMenu from "$lib/app/bootstrap/ui/view_location_menu.svelte";
  import type { WorkbenchViewDef } from "$lib/app/workbench/workbench_views";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS, SIDEBAR_VIEWS } from "$lib/app";
  import {
    FilePlus,
    FolderPlus,
    RefreshCw,
    FoldVertical,
    AppWindow,
  } from "@lucide/svelte";

  type Props = { views: WorkbenchViewDef[] };

  let { views }: Props = $props();

  const { stores, action_registry } = use_app_context();

  const is_vault_mode = $derived(stores.vault.is_vault_mode);
  const active_view = $derived(stores.ui.active_view("primary"));

  type HeaderAction = {
    icon: typeof FilePlus;
    label: string;
    onclick: () => void;
  };

  const explorer_header_actions: HeaderAction[] = [
    {
      icon: FilePlus,
      label: "New Note",
      onclick: () => void action_registry.execute(ACTION_IDS.note_create),
    },
    {
      icon: FolderPlus,
      label: "New Folder",
      onclick: () =>
        void action_registry.execute(
          ACTION_IDS.folder_request_create,
          stores.ui.selected_folder_path,
        ),
    },
    {
      icon: RefreshCw,
      label: "Refresh",
      onclick: () =>
        void action_registry.execute(ACTION_IDS.folder_refresh_tree),
    },
    {
      icon: FoldVertical,
      label: "Collapse All",
      onclick: () =>
        void action_registry.execute(ACTION_IDS.folder_collapse_all),
    },
    {
      icon: AppWindow,
      label: "Open in New Window",
      onclick: () => void action_registry.execute(ACTION_IDS.window_open_new),
    },
  ];

  const starred_header_actions: HeaderAction[] = [
    {
      icon: RefreshCw,
      label: "Refresh",
      onclick: () =>
        void action_registry.execute(ACTION_IDS.folder_refresh_tree),
    },
    {
      icon: FoldVertical,
      label: "Collapse All",
      onclick: () =>
        void action_registry.execute(ACTION_IDS.folder_collapse_all),
    },
  ];

  const dashboard_header_actions: HeaderAction[] = [
    {
      icon: RefreshCw,
      label: "Refresh",
      onclick: () =>
        void action_registry.execute(ACTION_IDS.folder_refresh_tree),
    },
  ];

  const sidebar_header_actions = $derived.by(() => {
    const view = active_view;
    if (is_vault_mode && view === SIDEBAR_VIEWS.starred)
      return starred_header_actions;
    if (is_vault_mode && view === SIDEBAR_VIEWS.dashboard)
      return dashboard_header_actions;
    return explorer_header_actions;
  });

  const header_title = $derived.by(() => {
    if (active_view === null || VAULT_HEADER_VIEWS.has(active_view))
      return null;
    return views.find((view) => view.id === active_view)?.label ?? null;
  });
</script>

<Sidebar.Root collapsible="none" class="w-full">
  <Sidebar.Header class="p-0">
    <div class="SidebarHeader">
      {#snippet header_top(props: Record<string, unknown>)}
        <div {...props} class="SidebarHeader__top">
          {#if header_title !== null}
            <span class="SidebarHeader__title">{header_title}</span>
          {:else}
            <VaultSwitcherDropdown
              recent_vaults={stores.vault.recent_vaults}
              pinned_vault_ids={stores.vault.pinned_vault_ids}
              current_vault_id={stores.vault.vault?.id ?? null}
              current_vault_name={stores.vault.vault?.name ?? ""}
              bind:open={stores.ui.vault_switcher_open}
              git_cache={stores.vault.vault_git_cache}
              on_select_vault={(id) => {
                void action_registry.execute(ACTION_IDS.vault_select, id);
              }}
              on_choose_vault={() => {
                void action_registry.execute(ACTION_IDS.vault_choose);
              }}
              on_manage_vaults={() => {
                void action_registry.execute(ACTION_IDS.vault_request_change);
              }}
              on_toggle_pin={(id) => {
                void action_registry.execute(ACTION_IDS.vault_toggle_pin, id);
              }}
              on_remove_vault={(id) => {
                void action_registry.execute(
                  ACTION_IDS.vault_remove_from_registry,
                  id,
                );
              }}
              on_reveal_vault={(path) => {
                void action_registry.execute(
                  ACTION_IDS.shell_reveal_in_file_manager,
                  path,
                );
              }}
              on_dropdown_opened={() => {
                void action_registry.execute(
                  ACTION_IDS.vault_fetch_git_info_for_list,
                );
              }}
              on_select_folder={() => {
                void action_registry.execute(ACTION_IDS.ui_select_folder, "");
              }}
              on_promote_to_vault={!is_vault_mode
                ? () => {
                    void action_registry.execute(ACTION_IDS.vault_promote);
                  }
                : undefined}
            />
          {/if}
        </div>
      {/snippet}
      {#if active_view !== null}
        <ViewLocationMenu
          current_location="primary"
          on_move={(location) =>
            void action_registry.execute(ACTION_IDS.ui_move_view, {
              view_id: active_view,
              location,
            })}
          on_reset={() =>
            void action_registry.execute(ACTION_IDS.ui_reset_view_locations)}
          trigger={header_top}
        />
      {:else}
        {@render header_top({})}
      {/if}
      <div class="SidebarHeader__actions">
        {#each sidebar_header_actions as action (action.label)}
          <Tooltip.Root>
            <Tooltip.Trigger>
              {#snippet child({ props })}
                <Button
                  {...props}
                  variant="ghost"
                  size="icon"
                  class="SidebarHeaderButton text-muted-foreground hover:bg-sidebar-accent dark:hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:ring-sidebar-ring"
                  aria-label={action.label}
                  onclick={action.onclick}
                >
                  <action.icon class="SidebarHeaderIcon" />
                </Button>
              {/snippet}
            </Tooltip.Trigger>
            <Tooltip.Content>{action.label}</Tooltip.Content>
          </Tooltip.Root>
        {/each}
      </div>
    </div>
  </Sidebar.Header>

  <Sidebar.Content class="overflow-hidden">
    <WorkbenchViewStack {views} {active_view} view_class="p-2" />
  </Sidebar.Content>

  <Sidebar.Rail />
</Sidebar.Root>

<style>
  .SidebarHeader {
    display: flex;
    flex-direction: column;
    border-block-end: 1px solid var(--sidebar-border);
  }

  .SidebarHeader__top {
    display: flex;
    align-items: center;
    height: var(--size-touch-md);
    padding-inline: var(--space-3);
  }

  .SidebarHeader__title {
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: left;
    font-weight: 500;
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }

  .SidebarHeader__actions {
    display: flex;
    align-items: center;
    padding-inline: var(--space-2);
    padding-block-end: var(--space-1);
  }

  :global(.SidebarHeaderButton) {
    width: var(--size-touch-sm);
    height: var(--size-touch-sm);
    transition: color var(--duration-fast) var(--ease-default);
  }

  :global(.SidebarHeaderIcon) {
    width: var(--size-icon-sm);
    height: var(--size-icon-sm);
  }
</style>
