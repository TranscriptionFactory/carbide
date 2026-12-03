<script lang="ts">
  let { show_escape = true }: { show_escape?: boolean } = $props();

  const kbd_class = "rounded border bg-muted px-1 font-mono text-foreground";
</script>

<div
  class="flex items-center gap-3 px-2 py-1 text-xs text-muted-foreground"
  data-slot="list-key-hints"
>
  <span><kbd class={kbd_class}>↑</kbd> <kbd class={kbd_class}>↓</kbd> navigate</span>
  <span><kbd class={kbd_class}>↵</kbd> open</span>
  {#if show_escape}
    <span><kbd class={kbd_class}>esc</kbd> close</span>
  {/if}
</div>
