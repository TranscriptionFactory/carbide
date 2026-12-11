<script lang="ts">
  import { tick } from "svelte";
  import type { CanvasNode } from "$lib/features/canvas/types/canvas";
  import { render_card_markdown_to_html } from "$lib/features/canvas/domain/canvas_note_renderer";

  interface Props {
    node: CanvasNode;
    rendered_content?: string | null;
    on_drag_start?:
      | ((e: PointerEvent, node: CanvasNode, resize: boolean) => void)
      | undefined;
    on_resize?:
      | ((id: string, width: number, height: number) => void)
      | undefined;
    on_select?: ((id: string) => void) | undefined;
    selected?: boolean;
    on_text?: ((id: string, text: string) => void) | undefined;
    on_move?: ((id: string, x: number, y: number) => void) | undefined;
    on_click?: ((file_path: string) => void) | undefined;
  }

  let {
    node,
    rendered_content = null,
    on_click,
    on_drag_start,
    on_resize,
    on_select,
    selected = false,
    on_text,
    on_move,
  }: Props = $props();

  let pointer_start_x = 0;
  let pointer_start_y = 0;

  function handle_pointerdown(e: PointerEvent) {
    pointer_start_x = e.clientX;
    pointer_start_y = e.clientY;
  }

  function handle_pointerup(e: PointerEvent) {
    if (!on_click || node.type !== "file") return;
    const dx = e.clientX - pointer_start_x;
    const dy = e.clientY - pointer_start_y;
    if (Math.abs(dx) < 5 && Math.abs(dy) < 5) {
      on_click(node.file);
    }
  }

  function nudge(event: KeyboardEvent, resize: boolean) {
    const offsets: Record<string, [number, number]> = {
      ArrowLeft: [-10, 0],
      ArrowRight: [10, 0],
      ArrowUp: [0, -10],
      ArrowDown: [0, 10],
    };
    const offset = offsets[event.key];
    if (!offset) return;
    event.preventDefault();
    if (resize)
      on_resize?.(node.id, node.width + offset[0], node.height + offset[1]);
    else on_move?.(node.id, node.x + offset[0], node.y + offset[1]);
  }

  const node_color = $derived(
    node.color ? `var(--canvas-color-${node.color}, ${node.color})` : undefined,
  );

  let editing = $state(false);
  let textarea: HTMLTextAreaElement | undefined = $state();
  let preview: HTMLDivElement | undefined = $state();
  const card_text = $derived(node.type === "text" ? node.text : "");
  const card_html = $derived(render_card_markdown_to_html(card_text));
  const show_textarea = $derived(editing || !card_text.trim());

  async function start_editing() {
    editing = true;
    await tick();
    textarea?.focus();
    textarea?.setSelectionRange(card_text.length, card_text.length);
  }

  async function stop_editing() {
    editing = false;
    await tick();
    preview?.focus();
  }

  function handle_preview_keydown(event: KeyboardEvent) {
    if (event.key !== "Enter" || event.target !== event.currentTarget) return;
    event.preventDefault();
    void start_editing();
  }

  function handle_textarea_keydown(event: KeyboardEvent) {
    if (event.key !== "Escape") return;
    event.preventDefault();
    void stop_editing();
  }

  function handle_textarea_blur() {
    if (document.hasFocus()) editing = false;
  }
</script>

<div
  class="CanvasNode CanvasNode--{node.type}"
  class:CanvasNode--clickable={node.type === "file" && !!on_click}
  class:outline-2={selected}
  class:outline-ring={selected}
  onfocusin={() => on_select?.(node.id)}
  style:left="{node.x}px"
  style:top="{node.y}px"
  style:width="{node.width}px"
  style:height="{node.height}px"
  style:--node-color={node_color}
  role={node.type === "file" && on_click ? "button" : undefined}
  onpointerdown={node.type === "file" && on_click
    ? handle_pointerdown
    : undefined}
  onpointerup={node.type === "file" && on_click ? handle_pointerup : undefined}
>
  {#if node.type === "text" && on_text && on_move}
    <div class="flex h-full flex-col">
      <button
        type="button"
        class="cursor-move touch-none select-none bg-muted px-2 text-left text-xs text-muted-foreground"
        aria-label="Move card"
        title="Drag or use arrow keys to move"
        onpointerdown={(event) => on_drag_start?.(event, node, false)}
        onkeydown={(event) => nudge(event, false)}>Move</button
      >
      {#if show_textarea}
        <textarea
          bind:this={textarea}
          aria-label="Card text"
          class="min-h-0 flex-1 resize-none bg-transparent p-2 text-foreground"
          value={node.text}
          onfocus={() => (editing = true)}
          onblur={handle_textarea_blur}
          onkeydown={handle_textarea_keydown}
          oninput={(event) => on_text?.(node.id, event.currentTarget.value)}
        ></textarea>
      {:else}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex -->
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div
          bind:this={preview}
          class="CanvasNode__markdown min-h-0 flex-1 overflow-y-auto p-2"
          tabindex="0"
          title="Double-click or press Enter to edit"
          ondblclick={start_editing}
          onkeydown={handle_preview_keydown}
        >
          {@html card_html}
        </div>
      {/if}
      {#if on_resize}
        <button
          type="button"
          class="cursor-nwse-resize touch-none select-none self-end bg-muted px-2 text-xs text-muted-foreground"
          aria-label="Resize card"
          title="Drag or use arrow keys to resize"
          onpointerdown={(event) => on_drag_start?.(event, node, true)}
          onkeydown={(event) => nudge(event, true)}>Resize</button
        >
      {/if}
    </div>
  {:else if node.type === "text"}
    <div class="CanvasNode__content CanvasNode__markdown">
      {@html card_html}
    </div>
  {:else if node.type === "file"}
    {#if rendered_content}
      <div class="CanvasNode__content CanvasNode__content--note">
        <div class="CanvasNode__note-header">
          {node.file.split("/").pop()}
        </div>
        <div class="CanvasNode__note-body CanvasNode__markdown">
          {@html rendered_content}
        </div>
      </div>
    {:else}
      <div class="CanvasNode__content CanvasNode__content--file">
        <span class="CanvasNode__icon">📄</span>
        <span class="CanvasNode__label">{node.file.split("/").pop()}</span>
      </div>
    {/if}
  {:else if node.type === "link"}
    <div class="CanvasNode__content CanvasNode__content--link">
      <span class="CanvasNode__icon">🔗</span>
      <span class="CanvasNode__label">{node.url}</span>
    </div>
  {:else if node.type === "group"}
    {#if node.label}
      <div class="CanvasNode__group-label">{node.label}</div>
    {/if}
  {/if}
</div>

<style>
  .CanvasNode {
    position: absolute;
    border-radius: 6px;
    overflow: hidden;
    box-sizing: border-box;
    pointer-events: auto;
  }

  .CanvasNode--clickable {
    cursor: pointer;
  }

  .CanvasNode--text,
  .CanvasNode--file,
  .CanvasNode--link {
    background: var(--node-color, var(--card));
    border: 1px solid var(--border);
    box-shadow: 0 1px 3px rgb(0 0 0 / 0.08);
  }

  .CanvasNode--group {
    background: var(--node-color, var(--muted));
    border: 1.5px dashed var(--border);
    opacity: 0.6;
  }

  .CanvasNode__content {
    padding: 12px;
    font-size: 13px;
    line-height: 1.5;
    color: var(--foreground);
    height: 100%;
    overflow: hidden;
  }

  .CanvasNode__content--file,
  .CanvasNode__content--link {
    display: flex;
    align-items: center;
    gap: 8px;
  }

  .CanvasNode__icon {
    font-size: 16px;
    flex-shrink: 0;
  }

  .CanvasNode__label {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    color: var(--muted-foreground);
    font-size: 12px;
  }

  .CanvasNode__group-label {
    position: absolute;
    top: -20px;
    left: 4px;
    font-size: 11px;
    font-weight: 500;
    color: var(--muted-foreground);
    white-space: nowrap;
  }

  .CanvasNode__content--note {
    display: flex;
    flex-direction: column;
    padding: 0;
    overflow: hidden;
  }

  .CanvasNode__note-header {
    padding: 6px 10px;
    font-size: 11px;
    font-weight: 600;
    color: var(--muted-foreground);
    border-bottom: 1px solid var(--border);
    background: var(--accent);
    flex-shrink: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .CanvasNode__note-body {
    padding: 8px 10px;
    overflow-y: auto;
    flex: 1;
    font-size: 12px;
    line-height: 1.5;
    color: var(--foreground);
  }

  .CanvasNode__markdown {
    word-break: break-word;
  }

  .CanvasNode__markdown :global(h1) {
    font-size: 15px;
    font-weight: 700;
    margin: 0 0 6px;
  }
  .CanvasNode__markdown :global(h2) {
    font-size: 14px;
    font-weight: 600;
    margin: 0 0 4px;
  }
  .CanvasNode__markdown :global(h3),
  .CanvasNode__markdown :global(h4),
  .CanvasNode__markdown :global(h5),
  .CanvasNode__markdown :global(h6) {
    font-size: 13px;
    font-weight: 600;
    margin: 0 0 4px;
  }
  .CanvasNode__markdown :global(p) {
    margin: 0 0 6px;
  }
  .CanvasNode__markdown :global(ul),
  .CanvasNode__markdown :global(ol) {
    margin: 0 0 6px;
    padding-left: 16px;
  }
  .CanvasNode__markdown :global(li) {
    margin-bottom: 2px;
  }
  .CanvasNode__markdown :global(pre) {
    margin: 0 0 6px;
    padding: 6px 8px;
    background: var(--muted);
    border-radius: 4px;
    overflow-x: auto;
    font-size: 11px;
  }
  .CanvasNode__markdown :global(code) {
    font-size: 11px;
    padding: 1px 3px;
    background: var(--muted);
    border-radius: 2px;
  }
  .CanvasNode__markdown :global(pre code) {
    padding: 0;
    background: none;
  }
  .CanvasNode__markdown :global(blockquote) {
    margin: 0 0 6px;
    padding-left: 8px;
    border-left: 2px solid var(--border);
    color: var(--muted-foreground);
  }
  .CanvasNode__markdown :global(a) {
    color: var(--primary);
    text-decoration: none;
  }
  .CanvasNode__markdown :global(hr) {
    border: none;
    border-top: 1px solid var(--border);
    margin: 6px 0;
  }
  .CanvasNode__markdown :global(table) {
    border-collapse: collapse;
    margin: 0 0 6px;
    font-size: 11px;
    width: 100%;
  }
  .CanvasNode__markdown :global(th),
  .CanvasNode__markdown :global(td) {
    border: 1px solid var(--border);
    padding: 3px 6px;
  }
  .CanvasNode__markdown :global(th) {
    background: var(--muted);
    font-weight: 600;
  }
</style>
