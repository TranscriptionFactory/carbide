<script lang="ts">
  import { X } from "@lucide/svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import { move_tab_focus } from "$lib/shared/a11y/tablist_keys";
  import WorkbenchViewStack from "$lib/app/bootstrap/ui/workbench_view_stack.svelte";
  import ViewLocationMenu from "$lib/app/bootstrap/ui/view_location_menu.svelte";
  import {
    WORKBENCH_LOCATION_LABELS,
    type WorkbenchLocation,
  } from "$lib/app/workbench/workbench_location";
  import type { WorkbenchViewDef } from "$lib/app/workbench/workbench_views";

  type Props = {
    location: Exclude<WorkbenchLocation, "primary">;
    views: WorkbenchViewDef[];
  };

  let { location, views }: Props = $props();

  const { stores, action_registry } = use_app_context();

  const active_view = $derived(stores.ui.active_view(location));

  const tab_stop = $derived(
    views.some((view) => view.id === active_view) ? active_view : views[0]?.id,
  );

  const badges: Partial<Record<string, () => number>> = {
    problems: () =>
      stores.diagnostics.error_count + stores.diagnostics.warning_count,
    lsp_results: () => stores.lsp.code_actions.length,
    query: () => stores.query.result?.total ?? 0,
  };

  function show(id: string) {
    void action_registry.execute(ACTION_IDS.ui_set_sidebar_view, id);
  }

  function move_view(view_id: string, to: WorkbenchLocation) {
    void action_registry.execute(ACTION_IDS.ui_move_view, {
      view_id,
      location: to,
    });
  }

  function reset_view_locations() {
    void action_registry.execute(ACTION_IDS.ui_reset_view_locations);
  }

  function close() {
    void action_registry.execute(ACTION_IDS.ui_close_location, location);
  }
</script>

<section
  class="WorkbenchTabHost"
  data-location={location}
  data-testid={"workbench-host-" + location}
  aria-label={WORKBENCH_LOCATION_LABELS[location]}
>
  <div class="WorkbenchTabHost__bar">
    <div class="WorkbenchTabHost__tabs" role="tablist">
      {#each views as view (view.id)}
        {@const badge = badges[view.id]?.() ?? 0}
        <ViewLocationMenu
          current_location={location}
          on_move={(to) => move_view(view.id, to)}
          on_reset={reset_view_locations}
        >
          {#snippet trigger(props)}
            <button
              {...props}
              type="button"
              role="tab"
              class="WorkbenchTabHost__tab"
              aria-selected={view.id === active_view}
              tabindex={view.id === tab_stop ? 0 : -1}
              data-state={view.id === active_view ? "active" : "inactive"}
              data-issues={view.id === "problems" && badge > 0 ? "" : undefined}
              data-testid={"workbench-tab-" + view.id}
              onclick={() => show(view.id)}
              onkeydown={move_tab_focus}
            >
              <view.icon class="WorkbenchTabHost__tab-icon" />
              {view.label}
              {#if badge > 0}
                <span class="WorkbenchTabHost__badge">{badge}</span>
              {/if}
            </button>
          {/snippet}
        </ViewLocationMenu>
      {/each}
    </div>
    <div class="WorkbenchTabHost__spacer"></div>
    <button
      type="button"
      class="WorkbenchTabHost__close"
      onclick={close}
      aria-label={"Close " + WORKBENCH_LOCATION_LABELS[location]}
      title={"Close " + WORKBENCH_LOCATION_LABELS[location]}
      data-testid={"workbench-host-close-" + location}
    >
      <X class="WorkbenchTabHost__close-icon" />
    </button>
  </div>
  <WorkbenchViewStack
    {views}
    {active_view}
    view_class={location === "secondary"
      ? "WorkbenchTabHost__view--scroll"
      : ""}
  />
</section>

<style>
  .WorkbenchTabHost {
    display: flex;
    flex-direction: column;
    height: 100%;
    min-width: 0;
    background-color: var(--background);
    color: var(--foreground);
  }

  .WorkbenchTabHost__bar {
    display: flex;
    align-items: center;
    height: var(--size-touch-sm, 2rem);
    box-shadow: inset 0 -1px 0 var(--border);
    padding-inline: var(--space-1);
    gap: var(--space-0-5);
    flex-shrink: 0;
  }

  .WorkbenchTabHost__tabs {
    display: flex;
    align-items: center;
    gap: var(--space-0-5);
    min-width: 0;
    overflow-x: auto;
    scrollbar-width: none;
  }

  .WorkbenchTabHost__tab {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    flex-shrink: 0;
    height: var(--size-touch-xs);
    padding-inline: var(--space-2);
    font-size: var(--text-xs);
    font-weight: 500;
    white-space: nowrap;
    color: var(--muted-foreground);
    border-radius: var(--radius-md) var(--radius-md) 0 0;
    transition:
      color var(--duration-normal) var(--ease-default),
      background-color var(--duration-normal) var(--ease-default),
      box-shadow var(--duration-normal) var(--ease-default);
  }

  .WorkbenchTabHost__tab:hover {
    color: var(--foreground);
    background-color: var(--accent);
  }

  .WorkbenchTabHost__tab[data-state="active"] {
    color: var(--foreground);
    background-color: var(--background);
    box-shadow: inset 0 0 0 1px var(--border);
  }

  .WorkbenchTabHost__tab[data-issues][data-state="inactive"] {
    color: var(--warning);
  }

  :global(.WorkbenchTabHost__tab-icon) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  .WorkbenchTabHost__badge {
    display: inline-flex;
    align-items: center;
    justify-content: center;
    min-width: 1.1em;
    padding: 0 var(--space-0-5);
    font-size: var(--text-xs);
    font-feature-settings: "tnum" 1;
    border-radius: var(--radius-full, 9999px);
    background-color: var(--muted);
    color: var(--muted-foreground);
    line-height: 1.4;
  }

  .WorkbenchTabHost__spacer {
    flex: 1;
  }

  .WorkbenchTabHost__close {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: var(--size-touch-xs);
    height: var(--size-touch-xs);
    border-radius: var(--radius-sm);
    color: var(--muted-foreground);
    opacity: 0.5;
    transition: opacity var(--duration-fast) var(--ease-default);
  }

  .WorkbenchTabHost__close:hover {
    opacity: 1;
    color: var(--foreground);
  }

  :global(.WorkbenchTabHost__close-icon) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  :global(.WorkbenchTabHost__view--scroll) {
    overflow-y: auto;
    padding-block-start: var(--space-2);
  }
</style>
