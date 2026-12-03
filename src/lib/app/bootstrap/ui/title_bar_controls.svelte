<script lang="ts">
  import {
    ArrowLeft,
    ArrowRight,
    PanelBottom,
    PanelLeft,
    PanelRight,
    Search,
  } from "@lucide/svelte";
  import * as Tooltip from "$lib/components/ui/tooltip/index.js";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import {
    ACTION_IDS,
    type ActionId,
  } from "$lib/app/action_registry/action_ids";
  import { format_hotkey_for_display } from "$lib/features/hotkey";
  import { step_index } from "$lib/shared/utils/navigation_history";
  import type { WorkbenchLocation } from "$lib/app/workbench/workbench_location";

  const { stores, action_registry } = use_app_context();

  type RegionToggle = {
    location: WorkbenchLocation;
    action_id: ActionId;
    label: string;
    icon: typeof PanelLeft;
  };

  const REGION_TOGGLES: readonly RegionToggle[] = [
    {
      location: "primary",
      action_id: ACTION_IDS.ui_toggle_sidebar,
      label: "Toggle Primary Side Bar",
      icon: PanelLeft,
    },
    {
      location: "panel",
      action_id: ACTION_IDS.ui_toggle_bottom_panel,
      label: "Toggle Panel",
      icon: PanelBottom,
    },
    {
      location: "secondary",
      action_id: ACTION_IDS.ui_toggle_context_rail,
      label: "Toggle Secondary Side Bar",
      icon: PanelRight,
    },
  ];

  const vault_name = $derived(stores.vault.vault?.name ?? null);
  const can_go_back = $derived(
    step_index(stores.tab.navigation_history, -1) !== null,
  );
  const can_go_forward = $derived(
    step_index(stores.tab.navigation_history, 1) !== null,
  );

  function hint_for(action_id: ActionId): string | null {
    const key = stores.ui.hotkeys_config.bindings.find(
      (binding) => binding.action_id === action_id,
    )?.key;
    return key ? format_hotkey_for_display(key) : null;
  }

  function tooltip_text(label: string, action_id: ActionId): string {
    const hint = hint_for(action_id);
    return hint ? `${label} (${hint})` : label;
  }

  function run(action_id: ActionId) {
    void action_registry.execute(action_id);
  }

  const open_notes_hint = $derived(hint_for(ACTION_IDS.omnibar_open));
</script>

{#snippet tip(text: string, button: import("svelte").Snippet<[object]>)}
  <Tooltip.Root delayDuration={500}>
    <Tooltip.Trigger>
      {#snippet child({ props })}
        {@render button(props)}
      {/snippet}
    </Tooltip.Trigger>
    <Tooltip.Content>{text}</Tooltip.Content>
  </Tooltip.Root>
{/snippet}

<Tooltip.Provider delayDuration={500}>
  <div class="TitleBarControls" data-tauri-drag-region>
    <div class="TitleBarControls__group" data-tauri-drag-region>
      {#snippet back_button(props: object)}
        <button
          {...props}
          type="button"
          data-no-drag
          class="TitleBarControls__btn"
          data-testid="title-bar-back"
          aria-label="Go Back"
          disabled={!can_go_back}
          onclick={() => run(ACTION_IDS.navigation_back)}
        >
          <ArrowLeft class="TitleBarControls__icon" />
        </button>
      {/snippet}
      {@render tip(
        tooltip_text("Go Back", ACTION_IDS.navigation_back),
        back_button,
      )}

      {#snippet forward_button(props: object)}
        <button
          {...props}
          type="button"
          data-no-drag
          class="TitleBarControls__btn"
          data-testid="title-bar-forward"
          aria-label="Go Forward"
          disabled={!can_go_forward}
          onclick={() => run(ACTION_IDS.navigation_forward)}
        >
          <ArrowRight class="TitleBarControls__icon" />
        </button>
      {/snippet}
      {@render tip(
        tooltip_text("Go Forward", ACTION_IDS.navigation_forward),
        forward_button,
      )}
    </div>

    <div class="TitleBarControls__center" data-tauri-drag-region>
      {#if vault_name !== null}
        <button
          type="button"
          data-no-drag
          class="TitleBarControls__command-center"
          data-testid="title-bar-command-center"
          onclick={() => run(ACTION_IDS.omnibar_open)}
        >
          <Search class="TitleBarControls__icon" aria-hidden="true" />
          <span class="TitleBarControls__vault-name">{vault_name}</span>
          {#if open_notes_hint}
            <kbd class="TitleBarControls__hint" data-testid="title-bar-hint"
              >{open_notes_hint}</kbd
            >
          {/if}
        </button>
      {/if}
    </div>

    <div class="TitleBarControls__group" data-tauri-drag-region>
      {#each REGION_TOGGLES as toggle (toggle.location)}
        {#snippet toggle_button(props: object)}
          <button
            {...props}
            type="button"
            data-no-drag
            class="TitleBarControls__btn"
            class:TitleBarControls__btn--active={stores.ui.is_location_open(
              toggle.location,
            )}
            data-testid="title-bar-toggle-{toggle.location}"
            aria-label={toggle.label}
            aria-pressed={stores.ui.is_location_open(toggle.location)}
            onclick={() => run(toggle.action_id)}
          >
            <toggle.icon class="TitleBarControls__icon" />
          </button>
        {/snippet}
        {@render tip(
          tooltip_text(toggle.label, toggle.action_id),
          toggle_button,
        )}
      {/each}
    </div>
  </div>
</Tooltip.Provider>

<style>
  .TitleBarControls {
    display: grid;
    grid-template-columns: 1fr minmax(0, 28rem) 1fr;
    align-items: center;
    flex: 1;
    min-width: 0;
    height: 100%;
    padding-inline: var(--space-2);
  }

  .TitleBarControls__group {
    display: flex;
    align-items: center;
    gap: var(--space-0-5, 2px);
  }

  .TitleBarControls__group:last-child {
    justify-content: flex-end;
  }

  .TitleBarControls__center {
    display: flex;
    justify-content: center;
    min-width: 0;
  }

  .TitleBarControls__btn,
  .TitleBarControls__command-center {
    -webkit-app-region: no-drag;
  }

  .TitleBarControls__btn {
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--size-touch-sm);
    height: var(--size-touch-sm);
    border-radius: var(--radius-sm);
    color: var(--muted-foreground);
    transition:
      color var(--duration-fast) var(--ease-default),
      background-color var(--duration-fast) var(--ease-default);
  }

  .TitleBarControls__btn:hover:not(:disabled) {
    color: var(--foreground);
    background-color: var(--muted);
  }

  .TitleBarControls__btn:disabled {
    opacity: 0.4;
  }

  .TitleBarControls__btn--active {
    color: var(--interactive);
  }

  .TitleBarControls__btn:focus-visible,
  .TitleBarControls__command-center:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: -2px;
  }

  .TitleBarControls__command-center {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    width: 100%;
    min-width: 0;
    height: var(--size-touch-sm);
    padding-inline: var(--space-3);
    border: 1px solid var(--border);
    border-radius: var(--radius-md);
    color: var(--muted-foreground);
    background-color: var(--muted);
    font-size: var(--text-sm);
  }

  .TitleBarControls__command-center:hover {
    color: var(--foreground);
  }

  .TitleBarControls__vault-name {
    flex: 1;
    min-width: 0;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    text-align: center;
  }

  .TitleBarControls__hint {
    font-family: var(--font-mono, ui-monospace, monospace);
    font-size: var(--text-xs);
    opacity: 0.7;
  }

  :global(.TitleBarControls__icon) {
    width: var(--size-icon-sm);
    height: var(--size-icon-sm);
  }
</style>
