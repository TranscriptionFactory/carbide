<script lang="ts">
  import { OMNIBAR_LEGEND } from "$lib/features/search/domain/omnibar_legend";
</script>

<div
  class="border-t border-border px-3 py-2.5"
  data-testid="omnibar-legend"
  aria-label="Omnibar prefixes"
>
  <div
    class="mb-2 text-xs font-medium uppercase tracking-wider text-muted-foreground"
  >
    Type a prefix to switch mode
  </div>
  <div class="grid grid-cols-3 gap-x-4 gap-y-2">
    {#each OMNIBAR_LEGEND as entry (entry.description)}
      <div class="flex min-w-0 items-center gap-2 text-xs">
        <span class="flex shrink-0 gap-1">
          {#each entry.prefixes as prefix (prefix)}
            <code class="rounded bg-muted px-1.5 py-0.5 text-foreground"
              >{prefix}</code
            >
          {/each}
        </span>
        <span class="truncate text-muted-foreground">{entry.description}</span>
      </div>
    {/each}
  </div>
</div>
