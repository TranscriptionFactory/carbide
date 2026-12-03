<script lang="ts">
  import type { Component, Snippet } from "svelte";

  let { host: Host }: { host: Component<{ children?: Snippet }> } = $props();
</script>

<Host>
  <span data-testid="slot-child">child</span>
</Host>
