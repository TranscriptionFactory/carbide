<script lang="ts">
  import { snippet_segments } from "$lib/features/search/domain/snippet_segments";

  let { snippet }: { snippet: string } = $props();

  const segments = $derived(snippet_segments(snippet));
</script>

{#each segments as segment, index (index)}{#if segment.hit}<mark
      class="SearchSnippet__hit">{segment.text}</mark
    >{:else}{segment.text}{/if}{/each}

<style>
  .SearchSnippet__hit {
    background: none;
    color: var(--foreground);
    font-weight: var(--weight-semibold);
  }
</style>
