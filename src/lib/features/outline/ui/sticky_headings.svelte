<script lang="ts">
  import type { OutlineHeading } from "$lib/features/outline/types/outline";

  interface Props {
    pinned: OutlineHeading[];
    band: { top: number; left: number; width: number };
    on_select: (heading_id: string) => void;
  }

  let { pinned, band, on_select }: Props = $props();
</script>

{#if pinned.length > 0}
  <div
    class="StickyHeadings"
    data-testid="sticky-headings"
    style:top="{band.top}px"
    style:left="{band.left}px"
    style:width="{band.width}px"
  >
    {#each pinned as heading, i (heading.id)}
      <button
        type="button"
        class="StickyHeadings__line"
        class:StickyHeadings__line--current={i === pinned.length - 1}
        data-testid="sticky-heading"
        data-level={heading.level}
        title={heading.text}
        onclick={() => on_select(heading.id)}
      >
        {heading.text || "(empty heading)"}
      </button>
    {/each}
  </div>
{/if}

<style>
  .StickyHeadings {
    position: absolute;
    z-index: 5;
    display: flex;
    flex-direction: column;
    gap: 1px;
    padding-block: var(--space-1);
    background-color: var(--background);
    border-bottom: 1px solid var(--border);
    box-shadow: var(--shadow-2);
  }

  .StickyHeadings__line {
    appearance: none;
    display: block;
    width: 100%;
    max-width: var(--editor-max-width);
    margin: 0 auto;
    padding: 0 var(--editor-gutter-inline);
    border: none;
    background: none;
    font: inherit;
    font-size: var(--text-sm);
    font-weight: 600;
    line-height: 1.5;
    text-align: start;
    color: var(--muted-foreground);
    white-space: nowrap;
    overflow: hidden;
    text-overflow: ellipsis;
    cursor: pointer;
  }

  .StickyHeadings__line--current {
    color: var(--foreground);
  }

  .StickyHeadings__line:hover {
    color: var(--foreground);
    background-color: var(--accent);
  }

  .StickyHeadings__line:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }
</style>
