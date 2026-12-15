<script lang="ts">
  import { Settings, CircleHelp } from "@lucide/svelte";
  import ViewLocationMenu from "$lib/app/bootstrap/ui/view_location_menu.svelte";
  import type { WorkbenchViewDef } from "$lib/app/workbench/workbench_views";
  import type { WorkbenchLocation } from "$lib/app/workbench/workbench_location";

  type Props = {
    sidebar_open: boolean;
    active_view: string | null;
    configured_views: Pick<WorkbenchViewDef, "id" | "label" | "icon">[];
    on_open_view: (id: string) => void;
    on_move_view: (id: string, location: WorkbenchLocation) => void;
    on_reset_view_locations: () => void;
    on_open_help: () => void;
    on_open_settings: () => void;
  };

  let {
    sidebar_open,
    active_view,
    configured_views,
    on_open_view,
    on_move_view,
    on_reset_view_locations,
    on_open_help,
    on_open_settings,
  }: Props = $props();
</script>

<!-- drag region only fires when the bar background itself is the event
     target, so the buttons inside stay fully clickable -->
<div class="ActivityBar" data-testid="activity-bar" data-tauri-drag-region>
  <div class="ActivityBar__section">
    {#each configured_views as view (view.id)}
      <ViewLocationMenu
        current_location="primary"
        on_move={(location) => on_move_view(view.id, location)}
        on_reset={on_reset_view_locations}
      >
        {#snippet trigger(props)}
          <button
            {...props}
            type="button"
            class="ActivityBar__button"
            class:ActivityBar__button--active={sidebar_open &&
              active_view === view.id}
            data-testid="activity-bar-button"
            data-view-id={view.id}
            onclick={() => on_open_view(view.id)}
            aria-pressed={sidebar_open && active_view === view.id}
            aria-label={view.label}
          >
            <view.icon class="ActivityBar__icon" />
          </button>
        {/snippet}
      </ViewLocationMenu>
    {/each}
  </div>

  <div class="ActivityBar__section">
    <button
      type="button"
      class="ActivityBar__button"
      data-testid="activity-bar-help"
      onclick={on_open_help}
      aria-label="Help"
    >
      <CircleHelp class="ActivityBar__icon" />
    </button>
    <button
      type="button"
      class="ActivityBar__button"
      data-testid="activity-bar-settings"
      onclick={on_open_settings}
      aria-label="Settings"
    >
      <Settings class="ActivityBar__icon" />
    </button>
  </div>
</div>

<style>
  .ActivityBar {
    display: flex;
    flex-direction: column;
    align-items: center;
    justify-content: space-between;
    flex-shrink: 0;
    width: var(--size-activity-bar);
    height: 100%;
    padding-block: var(--space-2);
    background-color: var(--activity-bar-bg);
    box-shadow: inset -1px 0 0 var(--sidebar-border);
  }

  :global([data-panel-style="floating"]) .ActivityBar {
    background-color: transparent;
    box-shadow: none;
  }

  .ActivityBar__section {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-1);
  }

  .ActivityBar__button {
    position: relative;
    display: grid;
    place-items: center;
    width: var(--size-touch-xs);
    height: var(--size-touch-xs);
    border-radius: var(--radius-sm);
    color: color-mix(
      in oklch,
      var(--activity-bar-fg) 65%,
      var(--activity-bar-bg)
    );
    transition:
      background-color var(--duration-normal) var(--ease-default),
      color var(--duration-normal) var(--ease-default);
  }

  .ActivityBar__button:hover {
    background-color: color-mix(
      in oklch,
      var(--activity-bar-fg) 8%,
      transparent
    );
    color: var(--activity-bar-fg);
  }

  .ActivityBar__button:focus-visible {
    color: var(--activity-bar-fg);
    outline: 2px solid var(--sidebar-ring);
    outline-offset: -2px;
  }

  .ActivityBar__button--active {
    color: var(--activity-bar-fg);
  }

  .ActivityBar__button--active::before {
    content: "";
    position: absolute;
    inset-block: var(--space-2);
    inset-inline-start: 0;
    width: 2px;
    background-color: var(--sidebar-active-bar);
    border-radius: 1px;
  }

  :global(.ActivityBar__icon) {
    width: var(--size-activity-icon);
    height: var(--size-activity-icon);
  }

  /* ----- Sidebar active-shape contract (activity bar) ----- */
  :global([data-sidebar-active="fill"]) .ActivityBar__button--active::before {
    display: none;
  }
  :global([data-sidebar-active="fill"]) .ActivityBar__button--active {
    background-color: var(--sidebar-accent);
    color: var(--sidebar-accent-foreground);
  }

  :global([data-sidebar-active="weight"]) .ActivityBar__button--active::before {
    background-color: var(--foreground);
  }

  :global([data-sidebar-active="invert"]) .ActivityBar__button--active::before {
    display: none;
  }
  :global([data-sidebar-active="invert"]) .ActivityBar__button--active {
    background-color: var(--interactive);
    color: var(--background);
  }
</style>
