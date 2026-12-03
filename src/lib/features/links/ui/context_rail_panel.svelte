<script lang="ts">
  import LinksPanel from "$lib/features/links/ui/links_panel.svelte";
  import RelatedPanel from "$lib/features/links/ui/related_panel.svelte";
  import { OutlinePanel } from "$lib/features/outline";
  import { MetadataPanel } from "$lib/features/metadata";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import EmptyMessage from "$lib/components/ui/empty_message.svelte";

  const { stores } = use_app_context();

  const outline_docked = $derived(
    stores.ui.editor_settings.outline_mode === "docked",
  );
</script>

<div class="ContextRailPanel" data-testid="context-rail-panel">
  {#if !stores.editor.open_note}
    <EmptyMessage text="Open a note to see its context" />
  {:else if stores.ui.context_rail_tab === "links"}
    <LinksPanel />
  {:else if stores.ui.context_rail_tab === "outline" && !outline_docked}
    <!-- svelte-ignore a11y_no_static_element_interactions -->
    <div data-vim-nav-region="outline" tabindex="-1" class="h-full">
      <OutlinePanel />
    </div>
  {:else if stores.ui.context_rail_tab === "metadata"}
    <MetadataPanel />
  {:else if stores.ui.context_rail_tab === "related"}
    <RelatedPanel />
  {/if}
</div>

<style>
  /* No min-width: the pane's minSize is percentage-capped, so a px floor here
     is a demand paneforge cannot honour and its wrapper hard-clips the excess.
     Panel content truncates instead. */
  .ContextRailPanel {
    height: 100%;
    background-color: var(--background);
    box-shadow: inset 1px 0 0 var(--border);
    overflow-y: auto;
    padding-block-start: var(--space-2);
  }

  :global([data-panel-style="floating"]) .ContextRailPanel {
    box-shadow: none;
  }
</style>
