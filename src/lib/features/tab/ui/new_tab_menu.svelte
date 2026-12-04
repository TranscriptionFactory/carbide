<script lang="ts">
  import { Plus } from "@lucide/svelte";
  import * as Popover from "$lib/components/ui/popover";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import {
    ACTION_IDS,
    type ActionId,
  } from "$lib/app/action_registry/action_ids";
  import { format_hotkey_for_display } from "$lib/features/hotkey";
  import type { Pane } from "$lib/features/tab/types/tab";

  const { pane }: { pane: Pane } = $props();
  const { stores, action_registry } = use_app_context();

  type Entry = { label: string; action_id: ActionId; disabled?: () => boolean };

  const ENTRIES: readonly Entry[] = [
    { label: "New Note", action_id: ACTION_IDS.note_create },
    {
      label: "Today's Daily Note",
      action_id: ACTION_IDS.daily_notes_open_today,
    },
    { label: "New Drawing", action_id: ACTION_IDS.canvas_create },
    {
      label: "Reopen Closed Tab",
      action_id: ACTION_IDS.tab_reopen_closed,
      disabled: () => stores.tab.closed_tab_history.length === 0,
    },
  ];

  let open = $state(false);

  function hotkey_for(action_id: ActionId): string | null {
    const key = stores.ui.hotkeys_config.bindings.find(
      (binding) => binding.action_id === action_id,
    )?.key;
    return key ? format_hotkey_for_display(key) : null;
  }

  async function run(action_id: ActionId) {
    open = false;
    await action_registry.execute(ACTION_IDS.tab_set_active_pane, pane);
    await action_registry.execute(action_id);
  }
</script>

<Popover.Root bind:open>
  <Popover.Trigger>
    {#snippet child({ props })}
      <button
        {...props}
        type="button"
        class="NewTabMenu__trigger"
        data-testid="new-tab-menu-trigger"
        aria-label="New tab"
      >
        <Plus class="NewTabMenu__icon" />
      </button>
    {/snippet}
  </Popover.Trigger>
  <Popover.Content class="w-60 p-1" align="end" data-testid="new-tab-menu">
    <div role="menu">
      {#each ENTRIES as entry (entry.action_id)}
        {@const hotkey = hotkey_for(entry.action_id)}
        <button
          type="button"
          role="menuitem"
          class="flex w-full items-center justify-between rounded-sm px-2 py-1.5 text-left text-sm hover:bg-accent hover:text-accent-foreground disabled:pointer-events-none disabled:opacity-50"
          data-testid="new-tab-menu-item"
          disabled={entry.disabled?.() ?? false}
          onclick={() => void run(entry.action_id)}
        >
          <span>{entry.label}</span>
          {#if hotkey}
            <span class="text-xs text-muted-foreground">{hotkey}</span>
          {/if}
        </button>
      {/each}
    </div>
  </Popover.Content>
</Popover.Root>

<style>
  .NewTabMenu__trigger {
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--size-tabbar);
    flex-shrink: 0;
    color: var(--muted-foreground);
    background: transparent;
    border: none;
  }

  .NewTabMenu__trigger:hover {
    color: var(--foreground);
  }

  :global(.NewTabMenu__icon) {
    width: var(--size-icon-sm);
    height: var(--size-icon-sm);
  }
</style>
