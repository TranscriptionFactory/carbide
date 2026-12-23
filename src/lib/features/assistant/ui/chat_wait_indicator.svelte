<script lang="ts">
  import { Loader2 } from "@lucide/svelte";
  import { format_wait_elapsed } from "$lib/features/assistant/domain/format_wait_elapsed";

  const {
    stage,
    provider_name,
  }: {
    stage: "searching" | "waiting" | "generating";
    provider_name: string;
  } = $props();

  const label = $derived.by(() => {
    if (stage === "generating") return `Waiting for ${provider_name}…`;
    if (stage === "waiting") {
      return "Waiting for the agent run in another chat to end…";
    }
    return "Searching your vault…";
  });

  let elapsed_ms = $state(0);

  // Mount-scoped, so the counter reports the whole wait rather than restarting
  // when retrieval hands over to generation.
  $effect(() => {
    const started = Date.now();
    const timer = setInterval(() => {
      elapsed_ms = Date.now() - started;
    }, 1000);
    return () => clearInterval(timer);
  });
</script>

<div
  class="flex items-center gap-2 text-sm text-muted-foreground"
  data-testid="chat-wait-indicator"
>
  <Loader2 class="size-4 animate-spin" />
  {label}
  <span class="text-xs tabular-nums">{format_wait_elapsed(elapsed_ms)}</span>
</div>
