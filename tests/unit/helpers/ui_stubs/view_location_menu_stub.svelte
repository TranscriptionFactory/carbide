<script lang="ts">
  import type { Snippet } from "svelte";
  let { trigger }: { trigger: Snippet<[Record<string, unknown>]> } = $props();
</script>

{@render trigger({})}
