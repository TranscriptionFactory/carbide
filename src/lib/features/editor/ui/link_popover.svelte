<script lang="ts">
  import { onMount, untrack } from "svelte";
  import type { EditorView } from "prosemirror-view";
  import {
    apply_link,
    link_selection_state,
    remove_link,
  } from "../adapters/formatting_toolbar_commands";

  interface Props {
    view: EditorView;
    on_close: () => void;
  }

  let { view, on_close }: Props = $props();

  const existing_href = untrack(() => link_selection_state(view).existing_href);
  const has_link = existing_href !== null;

  let href = $state(existing_href ?? "");
  let input_el = $state<HTMLInputElement | null>(null);

  onMount(() => {
    queueMicrotask(() => input_el?.focus());
  });

  function submit() {
    apply_link(view, href);
    on_close();
  }

  function remove() {
    remove_link(view);
    on_close();
  }
</script>

<div class="LinkPopover" role="dialog" aria-label="Edit link">
  <input
    bind:this={input_el}
    bind:value={href}
    type="url"
    placeholder="https://example.com"
    class="LinkPopover__input"
    onmousedown={(e) => e.stopPropagation()}
    onkeydown={(e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        submit();
      } else if (e.key === "Escape") {
        e.preventDefault();
        on_close();
      }
    }}
  />
  <button
    type="button"
    class="LinkPopover__action"
    onmousedown={(e) => {
      e.preventDefault();
      submit();
    }}
  >
    Apply
  </button>
  {#if has_link}
    <button
      type="button"
      class="LinkPopover__action LinkPopover__action--remove"
      onmousedown={(e) => {
        e.preventDefault();
        remove();
      }}
    >
      Remove
    </button>
  {/if}
</div>

<style>
  .LinkPopover {
    position: absolute;
    top: calc(100% + 4px);
    left: 4px;
    z-index: 20;
    display: flex;
    align-items: center;
    gap: 4px;
    padding: 6px;
    background-color: var(--popover);
    color: var(--popover-foreground);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    box-shadow: var(--shadow-2);
  }

  .LinkPopover__input {
    width: 240px;
    padding: 4px 8px;
    font-size: 0.875rem;
    color: var(--foreground);
    background-color: var(--background);
    border: 1px solid var(--input);
    border-radius: var(--radius-sm);
  }

  .LinkPopover__input:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }

  .LinkPopover__action {
    padding: 4px 10px;
    font-size: 0.875rem;
    color: var(--primary-foreground);
    background-color: var(--primary);
    border: none;
    border-radius: var(--radius-sm);
  }

  .LinkPopover__action--remove {
    color: var(--destructive-foreground);
    background-color: var(--destructive);
  }
</style>
