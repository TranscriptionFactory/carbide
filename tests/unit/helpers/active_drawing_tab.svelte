<script lang="ts">
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import DrawingTabView from "$lib/features/document/ui/drawing_tab_view.svelte";

  const { stores } = use_app_context();
  const tab = $derived(stores.tab.active_tab);
</script>

{#if tab?.kind === "document" && (tab.file_type === "canvas" || tab.file_type === "excalidraw")}
  <DrawingTabView
    tab_id={tab.id}
    file_path={tab.file_path}
    file_type={tab.file_type}
  />
{/if}
