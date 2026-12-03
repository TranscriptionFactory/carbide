<script lang="ts">
  import { SvelteSet } from "svelte/reactivity";
  import EmptyMessage from "$lib/components/ui/empty_message.svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { WORKBENCH_VIEW_BODIES } from "$lib/app/bootstrap/ui/workbench_view_components";
  import type { WorkbenchViewDef } from "$lib/app/workbench/workbench_views";

  type Props = {
    views: WorkbenchViewDef[];
    active_view: string | null;
    view_class?: string;
  };

  let { views, active_view, view_class = "" }: Props = $props();

  const { stores } = use_app_context();

  const opened = new SvelteSet<string>();

  $effect(() => {
    if (active_view) opened.add(active_view);
  });

  function is_mounted(view: WorkbenchViewDef): boolean {
    if (view.id === active_view) return true;
    return view.keep_alive && opened.has(view.id);
  }

  function plugin_view(id: string) {
    return stores.plugin.sidebar_views.find((view) => view.id === id);
  }
</script>

{#snippet view_body(view: WorkbenchViewDef)}
  {@const body = WORKBENCH_VIEW_BODIES[view.id]}
  {@const plugin = body ? undefined : plugin_view(view.id)}
  {#if view.requires_note && !stores.editor.open_note}
    <EmptyMessage text="Open a note to see its context" />
  {:else if body?.kind === "eager"}
    <body.component />
  {:else if body?.kind === "lazy"}
    {#await body.load() then mod}
      <mod.default />
    {:catch}
      <div
        class="flex h-full items-center justify-center text-sm text-destructive"
      >
        {body.error}
      </div>
    {/await}
  {:else if plugin?.panel_props}
    <plugin.panel {...plugin.panel_props} />
  {:else if plugin}
    <plugin.panel />
  {/if}
{/snippet}

<div class="WorkbenchViewStack" data-testid="workbench-view-stack">
  {#if views.length === 0}
    <EmptyMessage text="No views here. Move one from another side bar." />
  {/if}
  {#each views as view (view.id)}
    {#if is_mounted(view)}
      <div
        class="WorkbenchViewStack__view {view_class}"
        hidden={view.id !== active_view}
        data-view-id={view.id}
      >
        {#if view.nav_region}
          <!-- svelte-ignore a11y_no_static_element_interactions -->
          <div
            data-vim-nav-region={view.nav_region}
            tabindex="-1"
            class="h-full"
          >
            {@render view_body(view)}
          </div>
        {:else}
          {@render view_body(view)}
        {/if}
      </div>
    {/if}
  {/each}
</div>

<style>
  .WorkbenchViewStack {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .WorkbenchViewStack__view {
    display: flex;
    flex: 1;
    flex-direction: column;
    min-width: 0;
    min-height: 0;
  }

  .WorkbenchViewStack__view[hidden] {
    display: none;
  }
</style>
