<script lang="ts">
  import HashIcon from "@lucide/svelte/icons/hash";
  import ListTreeIcon from "@lucide/svelte/icons/list-tree";
  import CornerDownRightIcon from "@lucide/svelte/icons/corner-down-right";
  import type { OmnibarItem } from "$lib/shared/types/search";

  type PrefixItem = Extract<
    OmnibarItem,
    { kind: "heading" | "tag" | "line" | "hint" }
  >;

  let { item }: { item: PrefixItem } = $props();
</script>

{#if item.kind === "heading"}
  <div
    class="flex items-center gap-2 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
    style:padding-left="{(item.level - 1) * 12}px"
  >
    <ListTreeIcon />
    <span class="truncate font-medium text-foreground">{item.text}</span>
    <span class="ml-auto rounded bg-muted px-1.5 text-xs text-muted-foreground"
      >H{item.level}</span
    >
  </div>
{:else if item.kind === "tag"}
  <div
    class="flex items-center gap-2 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
  >
    <HashIcon />
    <span class="truncate font-medium text-foreground">{item.tag}</span>
    <span class="ml-auto rounded bg-muted px-1.5 text-xs text-muted-foreground"
      >{item.count}</span
    >
  </div>
{:else if item.kind === "line"}
  <div
    class="flex items-center gap-2 [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground"
  >
    <CornerDownRightIcon />
    <span class="truncate font-medium text-foreground"
      >Go to line {item.line}</span
    >
  </div>
{:else}
  <div class="text-sm text-muted-foreground">{item.message}</div>
{/if}
