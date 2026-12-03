<script lang="ts">
  import type { Snippet } from "svelte";
  import * as ContextMenu from "$lib/components/ui/context-menu/index.js";
  import {
    WORKBENCH_LOCATIONS,
    WORKBENCH_LOCATION_LABELS,
    is_workbench_location,
    type WorkbenchLocation,
  } from "$lib/app/workbench/workbench_location";

  type Props = {
    current_location: WorkbenchLocation;
    on_move: (location: WorkbenchLocation) => void;
    on_reset: () => void;
    trigger: Snippet<[Record<string, unknown>]>;
  };

  let { current_location, on_move, on_reset, trigger }: Props = $props();

  /* The context-menu trigger marks its element tabindex=-1; the wrapped
     buttons must stay in the tab order. */
  function focusable(props: Record<string, unknown>) {
    const { tabindex: _tabindex, ...rest } = props;
    return rest;
  }

  function move_to(location: string) {
    if (!is_workbench_location(location) || location === current_location)
      return;
    on_move(location);
  }
</script>

<ContextMenu.Root>
  <ContextMenu.Trigger>
    {#snippet child({ props })}
      {@render trigger(focusable(props))}
    {/snippet}
  </ContextMenu.Trigger>
  <ContextMenu.Portal>
    <ContextMenu.Content data-testid="view-location-menu">
      <ContextMenu.Sub>
        <ContextMenu.SubTrigger>Move view to</ContextMenu.SubTrigger>
        <ContextMenu.SubContent>
          <ContextMenu.RadioGroup
            value={current_location}
            onValueChange={move_to}
          >
            {#each WORKBENCH_LOCATIONS as location (location)}
              <ContextMenu.RadioItem
                value={location}
                data-testid={"move-view-to-" + location}
              >
                {WORKBENCH_LOCATION_LABELS[location]}
              </ContextMenu.RadioItem>
            {/each}
          </ContextMenu.RadioGroup>
        </ContextMenu.SubContent>
      </ContextMenu.Sub>
      <ContextMenu.Separator />
      <ContextMenu.Item data-testid="reset-view-locations" onSelect={on_reset}>
        Reset view locations
      </ContextMenu.Item>
    </ContextMenu.Content>
  </ContextMenu.Portal>
</ContextMenu.Root>
