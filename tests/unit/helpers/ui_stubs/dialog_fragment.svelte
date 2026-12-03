<script lang="ts">
  import type { Snippet } from "svelte";
  import type { HTMLAttributes } from "svelte/elements";

  type Props = HTMLAttributes<HTMLDivElement> & {
    class?: string;
    children?: Snippet;
    showCloseButton?: boolean;
  };

  let {
    class: class_name = "",
    children,
    showCloseButton: _show_close_button,
    ...rest
  }: Props = $props();
</script>

<div class={class_name} {...rest}>
  {@render children?.()}
</div>
