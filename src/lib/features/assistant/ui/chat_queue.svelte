<script lang="ts">
  import { PenLine, X } from "@lucide/svelte";
  import { Button } from "$lib/components/ui/button";
  import type { QueuedPrompt } from "$lib/features/assistant/state/assistant_chat_store.svelte";

  type Props = {
    prompts: QueuedPrompt[];
    is_running: boolean;
    on_edit: (id: string) => void;
    on_remove: (id: string) => void;
    on_send: () => void;
  };

  let { prompts, is_running, on_edit, on_remove, on_send }: Props = $props();
</script>

<div class="border-t px-2 py-1.5" data-testid="chat-queue">
  <div
    class="flex items-center justify-between gap-2 px-1 text-xs text-muted-foreground"
  >
    <span>
      {is_running
        ? "Queued. Each prompt sends when the reply before it is complete."
        : "Not sent. Send now, or continue after your next prompt."}
    </span>
    {#if !is_running}
      <Button
        variant="outline"
        size="xs"
        data-testid="chat-queue-send"
        onclick={on_send}
      >
        Send now
      </Button>
    {/if}
  </div>
  <ul class="max-h-32 overflow-y-auto" aria-label="Queued prompts">
    {#each prompts as prompt (prompt.id)}
      <li
        class="flex items-center gap-1 rounded px-1 hover:bg-muted"
        data-testid="chat-queued-prompt"
      >
        <span class="min-w-0 flex-1 truncate text-xs" title={prompt.text}
          >{prompt.text}</span
        >
        <Button
          variant="ghost"
          size="xs"
          aria-label="Edit queued prompt"
          title="Edit"
          onclick={() => on_edit(prompt.id)}
        >
          <PenLine class="size-3.5" />
        </Button>
        <Button
          variant="ghost"
          size="xs"
          aria-label="Remove queued prompt"
          title="Remove"
          onclick={() => on_remove(prompt.id)}
        >
          <X class="size-3.5" />
        </Button>
      </li>
    {/each}
  </ul>
</div>
