<script lang="ts">
  import { onMount, tick } from "svelte";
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
    // The tab has its new path already when a move ends this effect.
    const registered_id = tab_id;
    stores.canvas.register_scene_provider(registered_id, async () => {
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
    stores.canvas.register_svg_export_provider(registered_id, async () => {
      return excalidraw_host ? await excalidraw_host.export_svg() : "";
    });
    return () => {
      stores.canvas.unregister_scene_provider(registered_id);
      stores.canvas.unregister_svg_export_provider(registered_id);
    };
  });

  const canvas_data = $derived(canvas_state?.canvas_data ?? null);
  const editable = $derived(stores.canvas.can_edit(tab_id));
  let viewer: HTMLDivElement;
  async function add_card() {
    if (!canvas_state) return;
    const { camera, canvas_data } = canvas_state;
    const inset =
      (24 + ((canvas_data?.nodes.length ?? 0) % 6) * 24) / camera.zoom;
    await action_registry.execute(
      ACTION_IDS.canvas_add_card,
      tab_id,
      camera.x + inset,
      camera.y + inset,
    );
    await tick();
    const fields = viewer?.querySelectorAll<HTMLTextAreaElement>(
      'textarea[aria-label="Card text"]',
    );
    fields?.[fields.length - 1]?.focus({ preventScroll: true });
  }
  let selected_id = $state("");
  let destination = $state("");
  let edge_label = $state("");
  const node_names = $derived(
    new Map(
      canvas_data?.nodes.map((n, i) => {
        const name =
          n.type === "text"
            ? n.text
            : n.type === "file"
              ? n.file
              : n.type === "link"
                ? n.url
                : n.label;
        return [
          n.id,
          i +
            1 +
            ". " +
            ((typeof name === "string" && name.slice(0, 60)) || n.type),
        ];
      }),
    ),
  );
  const selected_node = $derived(node_names.has(selected_id));
  const selected_edge = $derived(
    canvas_data?.edges.some((e) => e.id === selected_id),
  );

  function select_item(id: string) {
    if (id === selected_id) return;
    selected_id = id;
    destination = "";
    edge_label = "";
  }

  function delete_selection() {
    void action_registry.execute(
      ACTION_IDS.canvas_delete_item,
      tab_id,
      selected_id,
    );
    select_item("");
  }

  function resize_card(id: string, width: number, height: number) {
    void action_registry.execute(
      ACTION_IDS.canvas_resize_card,
      tab_id,
      id,
      width,
      height,
    );
  }

  function move_card(id: string, x: number, y: number) {
    void action_registry.execute(ACTION_IDS.canvas_move_card, tab_id, id, x, y);
  }
  function edit_text(id: string, text: string) {
    void action_registry.execute(ACTION_IDS.canvas_edit_text, tab_id, id, text);
  }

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

<div class="CanvasViewer" bind:this={viewer}>
  {#if canvas_state?.status === "restoring"}
    <div role="status">Restoring board…</div>
  {:else if canvas_state?.status === "loading"}
    <div class="CanvasViewer__state">
      <span>Loading…</span>
    </div>
  {:else if canvas_state?.status === "error"}
    <div class="CanvasViewer__state CanvasViewer__state--error">
      <span>{canvas_state.error_message ?? "Failed to load"}</span>
      {#if stores.canvas.watches(canvas_state.vault_id, file_path)}
        <Button
          size="sm"
          variant="outline"
          onclick={() =>
            action_registry.execute(ACTION_IDS.canvas_revoke_board)}
          >Retry revoke and reload</Button
        >
      {/if}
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
      <div class="flex flex-wrap items-center gap-2 border-b px-2 py-1">
        {#if editable && canvas_state.board}
          <Button size="sm" onclick={add_card}>Add card</Button>
          <Button
            size="sm"
            variant="outline"
            disabled={!canvas_state.board.past.length}
            onclick={() =>
              action_registry.execute(ACTION_IDS.canvas_undo, tab_id)}
            >Undo</Button
          >
          <Button
            size="sm"
            variant="outline"
            disabled={!canvas_state.board.future.length}
            onclick={() =>
              action_registry.execute(ACTION_IDS.canvas_redo, tab_id)}
            >Redo</Button
          >
          <Button size="sm" variant="outline" onclick={handle_save_requested}
            >{canvas_state.board.save_error ? "Retry save" : "Save"}</Button
          >
          <span role="status" class="text-sm text-muted-foreground"
            >{canvas_state.board.saving
              ? "Saving…"
              : canvas_state.board.save_error
                ? "Not saved"
                : canvas_state.is_dirty
                  ? "Unsaved changes"
                  : "Saved"}</span
          >
        {:else if canvas_state.board?.readonly_reason}
          <span class="text-sm text-muted-foreground"
            >{canvas_state.board.readonly_reason}</span
          >
        {/if}
        {#if stores.git.enabled}
          <Button
            size="sm"
            variant="outline"
            onclick={() =>
              action_registry.execute(ACTION_IDS.git_open_history, tab_id)}
            >Board versions</Button
          >
        {/if}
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
      {#if editable && canvas_data && (canvas_data.nodes.length || canvas_data.edges.length)}
        <div
          class="flex flex-wrap items-center gap-2 border-b px-2 py-1 text-sm"
        >
          <select
            aria-label="Board selection"
            class="max-w-48 rounded border bg-background px-1"
            onkeydown={(event) => {
              if (event.key === "Delete" && (selected_node || selected_edge)) {
                event.preventDefault();
                delete_selection();
              }
            }}
            value={selected_id}
            onchange={(event) => select_item(event.currentTarget.value)}
          >
            <option value="">Select an item…</option>
            <optgroup label="Cards"
              >{#each node_names as [id, name] (id)}<option value={id}
                  >{name}</option
                >{/each}</optgroup
            >
            <optgroup label="Connections"
              >{#each canvas_data.edges as edge, index (edge.id)}<option
                  value={edge.id}
                  >{index + 1}. {node_names.get(edge.fromNode) ?? edge.fromNode} →
                  {node_names.get(edge.toNode) ?? edge.toNode}{edge.label
                    ? " · " + edge.label
                    : ""}</option
                >{/each}</optgroup
            >
          </select>
          {#if selected_node}
            <select
              aria-label="Connect to"
              class="max-w-48 rounded border bg-background px-1"
              bind:value={destination}
            >
              <option value="">Connect to…</option>
              {#each node_names as [id, name] (id)}<option value={id}
                  >{name}</option
                >{/each}
            </select>
            <input
              aria-label="Connection label"
              placeholder="Label (optional)"
              class="w-32 rounded border bg-background px-1"
              bind:value={edge_label}
            />
            <Button
              size="sm"
              variant="outline"
              disabled={!node_names.has(destination)}
              onclick={() =>
                action_registry.execute(
                  ACTION_IDS.canvas_connect,
                  tab_id,
                  selected_id,
                  destination,
                  edge_label || undefined,
                )}>Connect</Button
            >
          {/if}
          {#if selected_node || selected_edge}
            <Button size="sm" variant="outline" onclick={delete_selection}
              >{selected_node ? "Delete selection" : "Disconnect"}</Button
            >
          {/if}
        </div>
      {/if}
      {#if canvas_state.board?.save_error && editable}
        <div class="border-b px-2 py-1 text-sm">
          <p role="alert" class="text-destructive">
            {canvas_state.board.save_error}
          </p>
          <details>
            <summary>Recover unsaved board</summary>
            <label
              >Copy this draft to another file before restarting Carbide.
              <textarea
                readonly
                class="block w-full bg-background"
                value={JSON.stringify(canvas_state.board.document, null, 2)}
              ></textarea>
            </label>
          </details>
        </div>
      {/if}
      <CanvasSurface
        {selected_id}
        on_select={editable ? select_item : undefined}
        on_resize={editable ? resize_card : undefined}
        on_move={editable ? move_card : undefined}
        on_text={editable ? edit_text : undefined}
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
