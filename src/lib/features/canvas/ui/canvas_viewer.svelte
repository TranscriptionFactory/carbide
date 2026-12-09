<script lang="ts">
  import { onMount } from "svelte";
  import { Button } from "$lib/components/ui/button";
  import { ACTION_IDS } from "$lib/app";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import type {
    CanvasTabState,
    ExcalidrawScene,
  } from "$lib/features/canvas/state/canvas_store.svelte";
  import type { Camera } from "$lib/features/canvas/types/canvas";
  import CanvasSurface from "$lib/features/canvas/ui/canvas_surface.svelte";
  import ExcalidrawHost from "$lib/features/canvas/ui/excalidraw_host.svelte";

  interface Props {
    tab_id: string;
    file_path: string;
    file_type: "canvas" | "excalidraw";
  }

  let { tab_id, file_path, file_type }: Props = $props();
  const { stores, action_registry } = use_app_context();

  const canvas_state: CanvasTabState | undefined = $derived(
    stores.canvas.get_state(tab_id),
  );

  onMount(() => {
    const loaded_for_vault =
      canvas_state !== undefined &&
      canvas_state.vault_id === stores.vault.vault?.id;
    if (!loaded_for_vault) {
      void action_registry.execute(ACTION_IDS.canvas_open, file_path);
    }
  });

  let excalidraw_host: ExcalidrawHost | undefined = $state();

  let is_dark = $state(document.documentElement.classList.contains("dark"));

  $effect(() => {
    const observer = new MutationObserver(() => {
      is_dark = document.documentElement.classList.contains("dark");
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["class"],
    });
    return () => observer.disconnect();
  });

  $effect(() => {
    if (file_type !== "excalidraw") return;
    stores.canvas.register_scene_provider(tab_id, async () => {
      return excalidraw_host
        ? await excalidraw_host.get_scene()
        : (canvas_state?.excalidraw_scene ?? {
            type: "excalidraw",
            version: 2,
            source: "carbide",
            elements: [],
            appState: {},
          });
    });
    stores.canvas.register_svg_export_provider(tab_id, async () => {
      return excalidraw_host ? await excalidraw_host.export_svg() : "";
    });
    return () => {
      stores.canvas.unregister_scene_provider(tab_id);
      stores.canvas.unregister_svg_export_provider(tab_id);
    };
  });

  const canvas_data = $derived(canvas_state?.canvas_data ?? null);
  const has_md_file_nodes = $derived(
    canvas_data?.nodes.some(
      (n) => n.type === "file" && n.file.endsWith(".md"),
    ) ?? false,
  );

  $effect(() => {
    if (
      canvas_state?.status === "ready" &&
      has_md_file_nodes &&
      canvas_state.note_contents.size === 0
    ) {
      void action_registry.execute(
        ACTION_IDS.canvas_load_note_contents,
        tab_id,
      );
    }
  });

  const app_theme = $derived(is_dark ? ("dark" as const) : ("light" as const));
  const view_background_color = $derived(is_dark ? "#121212" : "#ffffff");

  function handle_camera_change(camera: Camera) {
    stores.canvas.set_camera(tab_id, camera);
  }

  function handle_excalidraw_change(scene: ExcalidrawScene) {
    stores.canvas.set_excalidraw_scene(tab_id, scene);
    stores.canvas.set_dirty(tab_id, true);
  }

  function handle_save_requested() {
    void action_registry.execute(ACTION_IDS.canvas_save, tab_id);
  }

  function handle_node_click(file_path: string) {
    void action_registry.execute(ACTION_IDS.note_open, {
      note_path: file_path,
    });
  }
</script>

<div class="CanvasViewer">
  {#if canvas_state?.status === "loading"}
    <div class="CanvasViewer__state">
      <span>Loading…</span>
    </div>
  {:else if canvas_state?.status === "error"}
    <div class="CanvasViewer__state CanvasViewer__state--error">
      <span>{canvas_state.error_message ?? "Failed to load"}</span>
    </div>
  {:else if canvas_state?.status === "ready"}
    {#if file_type === "excalidraw" && canvas_state.excalidraw_scene}
      <ExcalidrawHost
        bind:this={excalidraw_host}
        scene={canvas_state.excalidraw_scene}
        theme={app_theme}
        {view_background_color}
        on_change={handle_excalidraw_change}
        on_save_requested={handle_save_requested}
      />
    {:else if canvas_state.canvas_data}
      <div class="flex items-center gap-2 border-b px-2 py-1">
        {#if stores.canvas.watched_board}
          {#if stores.canvas.watches(canvas_state.vault_id, file_path)}
            <span class="text-sm text-muted-foreground">Watch-only board</span>
          {/if}
          <Button
            size="sm"
            variant="outline"
            onclick={() =>
              action_registry.execute(ACTION_IDS.canvas_revoke_board)}
            >Revoke Agent Board Access</Button
          >
        {:else}
          <Button
            size="sm"
            variant="outline"
            onclick={() =>
              action_registry.execute(ACTION_IDS.canvas_issue_board, tab_id)}
            >Share Canvas with Agent</Button
          >
        {/if}
      </div>
      <CanvasSurface
        canvas_data={canvas_state.canvas_data}
        camera={canvas_state.camera}
        on_camera_change={handle_camera_change}
        note_contents={canvas_state.note_contents}
        on_node_click={handle_node_click}
      />
    {/if}
  {:else}
    <div class="CanvasViewer__state">
      <span>No canvas loaded</span>
    </div>
  {/if}
</div>

<style>
  .CanvasViewer {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
  }

  .CanvasViewer__state {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 1;
    font-size: var(--text-sm);
    color: var(--muted-foreground);
  }

  .CanvasViewer__state--error {
    color: var(--destructive);
  }
</style>
