<script lang="ts">
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import type { OutlineHeading } from "$lib/features/outline/types/outline";
  import { compute_visible_headings } from "$lib/features/outline/domain/outline_view";
  import ChevronRightIcon from "@lucide/svelte/icons/chevron-right";
  import ListTreeIcon from "@lucide/svelte/icons/list-tree";

  const { stores, action_registry, services } = use_app_context();

  const headings = $derived(stores.outline.headings);
  const active_heading_id = $derived(stores.outline.active_heading_id);
  const collapsed_ids = $derived(stores.outline.collapsed_ids);
  const visual_editor_visible = $derived(
    stores.editor.editor_mode !== "source" || stores.editor.split_view,
  );

  let list_element = $state<HTMLElement>();
  let marker_top = $state(0);
  let marker_height = $state(0);

  $effect(() => {
    void visible_headings;
    if (!active_heading_id || !list_element) {
      marker_height = 0;
      return;
    }
    const item = list_element.querySelector<HTMLElement>(
      ".OutlinePanel__item--active",
    );
    if (!item) {
      marker_height = 0;
      return;
    }
    marker_top = item.offsetTop;
    marker_height = item.offsetHeight;
    item.scrollIntoView({ block: "nearest" });
  });

  const visible_headings = $derived(
    compute_visible_headings(headings, collapsed_ids),
  );

  function has_children(heading: OutlineHeading): boolean {
    const idx = headings.indexOf(heading);
    if (idx < 0 || idx >= headings.length - 1) return false;
    const next = headings[idx + 1];
    return next !== undefined && next.level > heading.level;
  }

  function handle_click(heading: OutlineHeading) {
    void action_registry.execute(
      ACTION_IDS.outline_scroll_to_heading,
      heading.id,
    );
  }

  function toggle_collapsed(
    event: MouseEvent | KeyboardEvent,
    heading: OutlineHeading,
  ) {
    event.stopPropagation();
    stores.outline.toggle_collapsed(heading.id);
    const document_active = stores.tab.active_tab?.kind === "document";
    if (event.altKey && visual_editor_visible && !document_active) {
      void action_registry.execute(
        ACTION_IDS.editor_fold_toggle,
        services.editor.heading_position(heading),
      );
    }
  }
</script>

<div class="OutlinePanel">
  {#if headings.length === 0}
    <div class="OutlinePanel__empty">
      <div class="OutlinePanel__empty-icon">
        <ListTreeIcon />
      </div>
      <p class="OutlinePanel__empty-text">No headings</p>
    </div>
  {:else}
    <nav class="OutlinePanel__list" bind:this={list_element}>
      <span
        class="OutlinePanel__marker"
        style:transform="translateY({marker_top}px)"
        style:height="{marker_height}px"
        style:opacity={marker_height > 0 ? 1 : 0}
      ></span>
      {#each visible_headings as heading (heading.id)}
        <button
          type="button"
          class="OutlinePanel__item"
          class:OutlinePanel__item--active={heading.id === active_heading_id}
          data-level={heading.level}
          title={heading.text}
          aria-current={heading.id === active_heading_id
            ? "location"
            : undefined}
          style="padding-inline-start: {(heading.level - 1) * 12 +
            8}px; --outline-depth: {heading.level - 1}"
          onclick={() => handle_click(heading)}
        >
          {#if has_children(heading)}
            <span
              role="button"
              tabindex="-1"
              class="OutlinePanel__chevron"
              class:OutlinePanel__chevron--collapsed={collapsed_ids.has(
                heading.id,
              )}
              onclick={(e) => toggle_collapsed(e, heading)}
              onkeydown={(e) => {
                if (e.key !== "Enter") return;
                e.preventDefault();
                toggle_collapsed(e, heading);
              }}
            >
              <ChevronRightIcon />
            </span>
          {:else}
            <span class="OutlinePanel__chevron-spacer"></span>
          {/if}
          <span class="OutlinePanel__item-text">
            {heading.text || "(empty heading)"}
          </span>
        </button>
      {/each}
    </nav>
  {/if}
</div>

<style>
  .OutlinePanel {
    height: 100%;
    overflow-y: auto;
    padding-block: var(--space-1);
  }

  .OutlinePanel__empty {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: center;
    gap: var(--space-2);
    padding: var(--space-6);
    color: var(--muted-foreground);
  }

  .OutlinePanel__empty-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: calc(var(--size-icon-lg) * 1.5);
    height: calc(var(--size-icon-lg) * 1.5);
  }

  :global(.OutlinePanel__empty-icon svg) {
    width: var(--size-icon-lg);
    height: var(--size-icon-lg);
  }

  .OutlinePanel__empty-text {
    font-size: var(--text-sm);
  }

  .OutlinePanel__list {
    position: relative;
    display: flex;
    flex-direction: column;
  }

  .OutlinePanel__marker {
    position: absolute;
    inset-block-start: 0;
    inset-inline-start: 0;
    width: 2px;
    background-color: var(--interactive);
    pointer-events: none;
    transition:
      transform var(--duration-slow) var(--ease-default),
      height var(--duration-slow) var(--ease-default),
      opacity var(--duration-fast) var(--ease-default);
  }

  .OutlinePanel__item {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    width: 100%;
    border: none;
    background: none;
    padding-block: var(--space-1);
    padding-inline-end: var(--space-2);
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    text-align: start;
    line-height: 1.4;
    background-image: repeating-linear-gradient(
      to right,
      var(--border) 0 1px,
      transparent 1px 12px
    );
    background-repeat: no-repeat;
    background-position-x: 8px;
    background-size: calc(var(--outline-depth, 0) * 12px) 100%;
    transition:
      color var(--duration-fast) var(--ease-default),
      background-color var(--duration-fast) var(--ease-default);
  }

  .OutlinePanel__item[data-level="1"] {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--secondary-foreground);
  }

  .OutlinePanel__item[data-level="2"] {
    color: var(--secondary-foreground);
  }

  .OutlinePanel__item:hover {
    color: var(--foreground);
    background-color: var(--accent);
  }

  .OutlinePanel__item.OutlinePanel__item--active {
    color: var(--interactive);
  }

  .OutlinePanel__chevron {
    display: flex;
    align-items: center;
    justify-content: center;
    flex-shrink: 0;
    width: var(--size-icon-sm);
    height: var(--size-icon-sm);
    border: none;
    background: none;
    cursor: pointer;
    padding: 0;
    color: inherit;
    transition: transform var(--duration-fast) var(--ease-default);
    transform: rotate(90deg);
  }

  .OutlinePanel__chevron--collapsed {
    transform: rotate(0deg);
  }

  :global(.OutlinePanel__chevron svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  .OutlinePanel__chevron-spacer {
    flex-shrink: 0;
    width: var(--size-icon-sm);
  }

  .OutlinePanel__item-text {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
</style>
