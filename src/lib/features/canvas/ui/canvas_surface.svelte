<script lang="ts">
  import type {
    Camera,
    CanvasData,
    CanvasNode,
  } from "$lib/features/canvas/types/canvas";
  import { zoom_at_point } from "$lib/features/canvas/domain/canvas_viewport";
  import CanvasNodeComponent from "$lib/features/canvas/ui/canvas_node.svelte";
  import CanvasEdges from "$lib/features/canvas/ui/canvas_edges.svelte";

  interface Props {
    canvas_data: CanvasData;
    camera: Camera;
    on_camera_change: (camera: Camera) => void;
    note_contents?: Map<string, string>;
    on_text?: ((id: string, text: string) => void) | undefined;
    on_move?: ((id: string, x: number, y: number) => void) | undefined;
    on_resize?:
      | ((id: string, width: number, height: number) => void)
      | undefined;
    on_select?: ((id: string) => void) | undefined;
    selected_id?: string | undefined;
    on_node_click?: (file_path: string) => void;
  }

  let {
    canvas_data,
    camera,
    on_camera_change,
    note_contents = new Map(),
    on_node_click,
    on_text,
    on_move,
    on_resize,
    on_select,
    selected_id,
  }: Props = $props();

  let container: HTMLDivElement;
  let is_panning = $state(false);
  let pan_start = $state({ x: 0, y: 0 });
  let camera_start = $state({ x: 0, y: 0 });

  const transform = $derived(
    `scale(${camera.zoom}) translate(${-camera.x}px, ${-camera.y}px)`,
  );

  let drag = $state<{
    id: string;
    pointer: number;
    resize: boolean;
    client_x: number;
    client_y: number;
    initial_x: number;
    initial_y: number;
    preview: { x: number; y: number } | { width: number; height: number };
  } | null>(null);
  const nodes = $derived(
    drag && on_move
      ? canvas_data.nodes.map((n) =>
          n.id === drag?.id ? { ...n, ...drag.preview } : n,
        )
      : canvas_data.nodes,
  );

  $effect(() => {
    if (!on_move || (drag?.resize && !on_resize)) drag = null;
  });

  function dimension(value: number, initial: number) {
    return Math.max(Math.min(64, initial), value);
  }

  function start_drag(event: PointerEvent, node: CanvasNode, resize: boolean) {
    if (
      !on_move ||
      (resize && !on_resize) ||
      event.button !== 0 ||
      event.shiftKey ||
      drag
    )
      return;
    event.preventDefault();
    on_select?.(node.id);
    drag = {
      id: node.id,
      pointer: event.pointerId,
      resize,
      client_x: event.clientX,
      client_y: event.clientY,
      initial_x: resize ? node.width : node.x,
      initial_y: resize ? node.height : node.y,
      preview: resize
        ? { width: node.width, height: node.height }
        : { x: node.x, y: node.y },
    };
    container?.setPointerCapture(event.pointerId);
  }

  function handle_wheel(event: WheelEvent) {
    event.preventDefault();
    if (drag) return;

    if (event.ctrlKey || event.metaKey) {
      const rect = container.getBoundingClientRect();
      const screen_x = event.clientX - rect.left;
      const screen_y = event.clientY - rect.top;
      const delta = -event.deltaY * 0.005;
      const new_zoom = camera.zoom * (1 + delta);
      on_camera_change(zoom_at_point(camera, screen_x, screen_y, new_zoom));
    } else {
      on_camera_change({
        x: camera.x + event.deltaX / camera.zoom,
        y: camera.y + event.deltaY / camera.zoom,
        zoom: camera.zoom,
      });
    }
  }

  function handle_pointerdown(event: PointerEvent) {
    if (drag) return;
    if (event.button === 1 || (event.button === 0 && event.shiftKey)) {
      event.preventDefault();
      is_panning = true;
      pan_start = { x: event.clientX, y: event.clientY };
      camera_start = { x: camera.x, y: camera.y };
      container?.setPointerCapture(event.pointerId);
    }
  }

  function handle_pointermove(event: PointerEvent) {
    if (drag && drag.pointer === event.pointerId) {
      const x = drag.initial_x + (event.clientX - drag.client_x) / camera.zoom;
      const y = drag.initial_y + (event.clientY - drag.client_y) / camera.zoom;
      drag.preview = drag.resize
        ? {
            width: dimension(x, drag.initial_x),
            height: dimension(y, drag.initial_y),
          }
        : { x, y };
      return;
    }
    if (!is_panning) return;
    const dx = (event.clientX - pan_start.x) / camera.zoom;
    const dy = (event.clientY - pan_start.y) / camera.zoom;
    on_camera_change({
      x: camera_start.x - dx,
      y: camera_start.y - dy,
      zoom: camera.zoom,
    });
  }

  function handle_pointerup(event: PointerEvent) {
    if (drag?.pointer === event.pointerId) {
      handle_pointermove(event);
      const { preview } = drag;
      if ("width" in preview)
        on_resize?.(drag.id, preview.width, preview.height);
      else on_move?.(drag.id, preview.x, preview.y);
      drag = null;
    }
    if (is_panning) {
      is_panning = false;
      container?.releasePointerCapture(event.pointerId);
    }
  }
</script>

<!-- svelte-ignore a11y_no_static_element_interactions -->
<!-- svelte-ignore a11y_no_noninteractive_tabindex -->
<div
  class="CanvasSurface"
  class:CanvasSurface--panning={is_panning}
  bind:this={container}
  onwheel={handle_wheel}
  onpointerdown={handle_pointerdown}
  onpointermove={handle_pointermove}
  onpointerup={handle_pointerup}
  onlostpointercapture={() => {
    drag = null;
    is_panning = false;
  }}
  onpointercancel={() => {
    drag = null;
    is_panning = false;
  }}
  role="application"
  aria-label="Canvas"
  tabindex="0"
>
  <div class="CanvasSurface__world" style:transform>
    <CanvasEdges edges={canvas_data.edges} {nodes} />
    {#each nodes as node, index (on_move ? node.id : index)}
      <CanvasNodeComponent
        {node}
        {on_text}
        {on_move}
        on_resize={on_resize
          ? (id, width, height) => {
              on_resize?.(
                id,
                dimension(width, node.width),
                dimension(height, node.height),
              );
            }
          : undefined}
        {on_select}
        selected={node.id === selected_id}
        on_drag_start={start_drag}
        rendered_content={note_contents.get(node.id) ?? null}
        on_click={on_node_click}
      />
    {/each}
  </div>

  <div class="CanvasSurface__zoom-indicator">
    {Math.round(camera.zoom * 100)}%
  </div>
</div>

<style>
  .CanvasSurface {
    position: relative;
    width: 100%;
    height: 100%;
    overflow: hidden;
    cursor: grab;
    background-color: var(--background);
    background-image: radial-gradient(
      circle,
      var(--border) 0.5px,
      transparent 0.5px
    );
    background-size: 20px 20px;
  }

  .CanvasSurface--panning {
    cursor: grabbing;
  }

  .CanvasSurface__world {
    position: absolute;
    inset: 0;
    transform-origin: 0 0;
    pointer-events: none;
  }

  .CanvasSurface__zoom-indicator {
    position: absolute;
    bottom: 12px;
    right: 12px;
    padding: 2px 8px;
    font-size: 11px;
    color: var(--muted-foreground);
    background: var(--card);
    border: 1px solid var(--border);
    border-radius: 4px;
    pointer-events: none;
    user-select: none;
  }
</style>
