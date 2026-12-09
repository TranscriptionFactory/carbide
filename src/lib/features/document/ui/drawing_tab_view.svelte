<script lang="ts">
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { CanvasViewer } from "$lib/features/canvas";
  import SourceViewToggle from "$lib/features/document/ui/source_view_toggle.svelte";

  interface Props {
    tab_id: string;
    file_path: string;
    file_type: "canvas" | "excalidraw";
  }

  let { tab_id, file_path, file_type }: Props = $props();
  const { stores } = use_app_context();
</script>

<div class="DrawingTabView">
  {#if !stores.canvas.watches(stores.vault.vault?.id ?? "", file_path)}
    <SourceViewToggle {file_type} source_view={false} />
  {/if}
  <div class="DrawingTabView__body">
    {#key tab_id}
      <CanvasViewer {tab_id} {file_path} {file_type} />
    {/key}
  </div>
</div>

<style>
  .DrawingTabView {
    display: flex;
    flex-direction: column;
    height: 100%;
  }

  .DrawingTabView__body {
    flex: 1;
    min-height: 0;
  }
</style>
