<script lang="ts">
  import type { Snippet } from "svelte";
  import * as ContextMenu from "$lib/components/ui/context-menu/index.js";
  import type { StatusBarItemDef } from "../domain/status_bar_items";

  type Props = {
    defs: readonly StatusBarItemDef[];
    hidden: readonly string[];
    on_toggle: (id: string) => void;
    children: Snippet;
  };

  let { defs, hidden, on_toggle, children }: Props = $props();

  let target_id = $state<string | null>(null);

  const target_def = $derived(defs.find((def) => def.id === target_id));

  function remember_target(event: MouseEvent) {
    const slot =
      event.target instanceof Element
        ? event.target.closest<HTMLElement>("[data-status-item]")
        : null;
    target_id = slot?.dataset.statusItem ?? null;
  }
</script>

<ContextMenu.Root>
  <ContextMenu.Trigger class="contents" oncontextmenu={remember_target}>
    {@render children()}
  </ContextMenu.Trigger>
  <ContextMenu.Portal>
    <ContextMenu.Content data-testid="status-bar-menu">
      {#if target_def}
        <ContextMenu.Item
          data-testid="status-bar-menu-hide"
          onSelect={() => on_toggle(target_def.id)}
          disabled={hidden.includes(target_def.id)}
        >
          Hide {target_def.label}
        </ContextMenu.Item>
        <ContextMenu.Separator />
      {/if}
      {#each defs as def (def.id)}
        <ContextMenu.CheckboxItem
          data-testid="status-bar-menu-item-{def.id}"
          checked={!hidden.includes(def.id)}
          onCheckedChange={() => on_toggle(def.id)}
        >
          {def.label}
        </ContextMenu.CheckboxItem>
      {/each}
    </ContextMenu.Content>
  </ContextMenu.Portal>
</ContextMenu.Root>
