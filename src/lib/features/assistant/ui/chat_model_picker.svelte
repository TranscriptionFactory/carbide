<script lang="ts">
  import { Check, ChevronDown } from "@lucide/svelte";
  import * as Popover from "$lib/components/ui/popover";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import { known_models } from "$lib/features/assistant/domain/chat_model";
  import { is_plain_enter } from "$lib/shared/utils/keyboard";
  import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";

  type Props = {
    provider: AiProviderConfig;
    providers: AiProviderConfig[];
    chosen: string | null;
    on_change: (model: string | null) => void;
  };

  let { provider, providers, chosen, on_change }: Props = $props();

  let open = $state(false);
  let typed = $state("");

  const default_model = $derived(provider.model ?? null);
  const names = $derived(
    known_models(provider, providers).filter((name) => name !== default_model),
  );
  const options = $derived([
    {
      model: null,
      label: default_model ? `${default_model} (default)` : "Default model",
    },
    ...[
      ...new Set([
        ...names,
        ...(chosen && chosen !== default_model ? [chosen] : []),
      ]),
    ].map((name) => ({ model: name, label: name })),
  ]);

  function pick(model: string | null) {
    open = false;
    typed = "";
    on_change(model === default_model ? null : model);
  }

  function pick_typed() {
    const name = typed.trim();
    if (name !== "") pick(name);
  }
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <Button
        {...props}
        variant="ghost"
        size="sm"
        class="min-w-0 max-w-40 px-2 font-normal text-muted-foreground"
        data-testid="chat-model-trigger"
        aria-label={`Model for this chat: ${chosen ?? default_model ?? "Default model"}`}
        title="Model for this chat"
      >
        <span class="truncate"
          >{chosen ?? default_model ?? "Default model"}</span
        >
        <ChevronDown class="size-3.5 shrink-0" />
      </Button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content align="start" class="w-64 p-2">
    <p class="px-2 pb-1 text-xs text-muted-foreground">Model for this chat</p>
    <div class="flex max-h-48 flex-col overflow-y-auto">
      {#each options as option (option.model)}
        <button
          type="button"
          class="flex items-center justify-between gap-2 rounded px-2 py-1 text-left text-sm hover:bg-accent hover:text-accent-foreground"
          data-testid="chat-model-option"
          aria-pressed={option.model === chosen}
          onclick={() => pick(option.model)}
        >
          <span class="truncate">{option.label}</span>
          {#if option.model === chosen}
            <Check class="size-3.5 shrink-0" />
          {/if}
        </button>
      {/each}
    </div>
    <div class="flex items-center gap-1 pt-2">
      <Input
        bind:value={typed}
        class="h-8 flex-1"
        placeholder="Other model name"
        aria-label="Other model name"
        data-testid="chat-model-input"
        onkeydown={(event: KeyboardEvent) => {
          if (!is_plain_enter(event)) return;
          event.preventDefault();
          pick_typed();
        }}
      />
      <Button
        variant="outline"
        size="sm"
        disabled={typed.trim() === ""}
        onclick={pick_typed}
      >
        Use
      </Button>
    </div>
  </Popover.Content>
</Popover.Root>
