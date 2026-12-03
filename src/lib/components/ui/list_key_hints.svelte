<script lang="ts">
  type Props = {
    enter_label?: string;
    escape_label?: string;
    show_escape?: boolean;
  };

  let {
    enter_label = "open",
    escape_label = "close",
    show_escape = true,
  }: Props = $props();

  const kbd_class = "rounded border bg-muted px-1 font-mono text-foreground";
</script>

<div
  class="flex items-center gap-3 px-2 py-1 text-xs text-muted-foreground"
  data-slot="list-key-hints"
>
  <span><kbd class={kbd_class}>↑</kbd> <kbd class={kbd_class}>↓</kbd> navigate</span>
  <span><kbd class={kbd_class}>↵</kbd> {enter_label}</span>
  {#if show_escape}
    <span><kbd class={kbd_class}>esc</kbd> {escape_label}</span>
  {/if}
</div>
