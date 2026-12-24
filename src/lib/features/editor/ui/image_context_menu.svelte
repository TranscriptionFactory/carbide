<script lang="ts">
  import { ACTION_IDS } from "$lib/app";
  import type { EditorView } from "prosemirror-view";
  import { image_context_menu_plugin_key } from "$lib/features/editor/adapters/image_context_menu_plugin";
  import {
    Link,
    ExternalLink,
    Trash2,
    Pencil,
    Minus,
  } from "@lucide/svelte/icons";
  import * as ContextMenu from "$lib/components/ui/context-menu";
  import ImageAltEditor from "./image_alt_editor.svelte";

  let {
    view,
    on_action,
    on_close,
  }: {
    view: EditorView;
    on_action: (action_id: string, src: string) => void;
    on_close: () => void;
  } = $props();

  // The extension mounts this component for each opening of the menu.
  // svelte-ignore state_referenced_locally
  const menu = image_context_menu_plugin_key.getState(view.state);
  // svelte-ignore state_referenced_locally
  const is_editable = view.editable;
  const pointer = {
    getBoundingClientRect: () => new DOMRect(menu?.clientX, menu?.clientY),
  };

  let show_alt_editor = $state(false);

  const resize_presets = [25, 50, 75, 100] as const;

  function image_pos(): number {
    return image_context_menu_plugin_key.getState(view.state)?.pos ?? -1;
  }

  function execute_action(action_id: string, src: string) {
    on_action(action_id, src);
    on_close();
  }

  function set_width(width: string) {
    const pos = image_pos();
    const node = pos < 0 ? null : view.state.doc.nodeAt(pos);
    if (!node) return;
    view.dispatch(
      view.state.tr.setNodeMarkup(pos, undefined, { ...node.attrs, width }),
    );
    on_close();
  }

  function shown_width(): number {
    const dom = view.nodeDOM(image_pos());
    const image =
      dom instanceof HTMLImageElement
        ? dom
        : dom instanceof Element
          ? dom.querySelector("img")
          : null;
    return image?.offsetWidth ?? 0;
  }

  function resize_to_percent(percent: number) {
    const width = Math.round((shown_width() * percent) / 100);
    if (width > 0) set_width(`${String(width)}px`);
    else on_close();
  }

  function delete_image() {
    const pos = image_pos();
    const node = pos < 0 ? null : view.state.doc.nodeAt(pos);
    if (!node) return;
    view.dispatch(view.state.tr.delete(pos, pos + node.nodeSize));
  }
</script>

{#if menu}
  <ContextMenu.Root
    open={!show_alt_editor}
    onOpenChange={(open) => {
      if (!open && !show_alt_editor) on_close();
    }}
  >
    <ContextMenu.Trigger class="hidden" />
    <ContextMenu.Content
      customAnchor={pointer}
      onCloseAutoFocus={(event) => {
        if (show_alt_editor) event.preventDefault();
      }}
    >
      {#if is_editable}
        <ContextMenu.Item onSelect={() => (show_alt_editor = true)}>
          <Pencil class="mr-2 h-4 w-4" />
          Edit Alt Text
        </ContextMenu.Item>

        <ContextMenu.Separator />

        <ContextMenu.Sub>
          <ContextMenu.SubTrigger>
            <Minus class="mr-2 h-4 w-4" />
            Resize
          </ContextMenu.SubTrigger>
          <ContextMenu.SubContent>
            {#each resize_presets as pct}
              <ContextMenu.Item onSelect={() => resize_to_percent(pct)}>
                {pct}%
              </ContextMenu.Item>
            {/each}
            <ContextMenu.Separator />
            <ContextMenu.Item onSelect={() => set_width("")}>
              Original Size
            </ContextMenu.Item>
          </ContextMenu.SubContent>
        </ContextMenu.Sub>

        <ContextMenu.Separator />
      {/if}

      <ContextMenu.Item
        onSelect={() => execute_action(ACTION_IDS.image_copy_url, menu.src)}
      >
        <Link class="mr-2 h-4 w-4" />
        Copy Image URL
      </ContextMenu.Item>

      {#if !menu.isLocal}
        <ContextMenu.Item
          onSelect={() =>
            execute_action(ACTION_IDS.image_open_in_browser, menu.src)}
        >
          <ExternalLink class="mr-2 h-4 w-4" />
          Open in Browser
        </ContextMenu.Item>
      {/if}

      {#if is_editable}
        <ContextMenu.Separator />

        <ContextMenu.Item onSelect={delete_image}>
          <Trash2 class="mr-2 h-4 w-4 text-destructive" />
          <span class="text-destructive">Delete Image</span>
        </ContextMenu.Item>
      {/if}
    </ContextMenu.Content>
  </ContextMenu.Root>
{/if}

{#if show_alt_editor && menu}
  <ImageAltEditor
    {view}
    get_pos={image_pos}
    current_alt={menu.alt}
    x={menu.clientX}
    y={menu.clientY}
    {on_close}
  />
{/if}
