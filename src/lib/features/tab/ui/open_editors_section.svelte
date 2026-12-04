<script lang="ts">
  import { Pin, X } from "@lucide/svelte";
  import CollapsibleSection from "$lib/components/ui/collapsible_section.svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import { tab_display_title } from "$lib/features/tab/domain/tab_display_title";
  import type { Tab } from "$lib/features/tab/types/tab";

  const { stores, action_registry } = use_app_context();

  const tabs = $derived(stores.tab.tabs);
  const active_tab_id = $derived(stores.tab.active_tab_id);

  function display_title(tab: Tab): string {
    return tab_display_title(
      tab,
      (id) => stores.assistant_sessions.get(id)?.title,
    );
  }

  function activate(tab_id: string) {
    void action_registry.execute(ACTION_IDS.tab_activate, tab_id);
  }

  function close(event: MouseEvent, tab_id: string) {
    event.stopPropagation();
    void action_registry.execute(ACTION_IDS.tab_close, tab_id);
  }
</script>

<CollapsibleSection
  title="Open editors"
  count={tabs.length}
  open={stores.ui.explorer_open_editors_expanded}
  on_toggle={() =>
    (stores.ui.explorer_open_editors_expanded =
      !stores.ui.explorer_open_editors_expanded)}
>
  <ul class="max-h-48 overflow-y-auto" aria-label="Open editors">
    {#each tabs as tab (tab.id)}
      <li>
        <div
          class="group flex w-full items-center gap-1.5 px-2 py-1 text-xs hover:bg-sidebar-accent hover:text-sidebar-accent-foreground {tab.id ===
          active_tab_id
            ? 'bg-sidebar-accent text-sidebar-accent-foreground'
            : 'text-muted-foreground'}"
        >
          <button
            type="button"
            class="flex min-w-0 flex-1 items-center gap-1.5 text-start focus-visible:outline-2 focus-visible:outline-sidebar-ring"
            aria-current={tab.id === active_tab_id ? "true" : undefined}
            data-testid="open-editor-row"
            onclick={() => activate(tab.id)}
          >
            {#if tab.is_pinned}
              <Pin class="size-3 shrink-0" aria-label="Pinned" />
            {/if}
            <span class="truncate">{display_title(tab)}</span>
            {#if tab.is_dirty}
              <span
                class="size-1.5 shrink-0 rounded-full bg-foreground"
                role="img"
                aria-label="Unsaved changes"
              ></span>
            {/if}
          </button>
          <button
            type="button"
            class="shrink-0 rounded-sm p-0.5 opacity-0 hover:bg-sidebar-border focus-visible:opacity-100 group-hover:opacity-100"
            aria-label="Close {display_title(tab)}"
            data-testid="open-editor-close"
            onclick={(event: MouseEvent) => close(event, tab.id)}
          >
            <X class="size-3" />
          </button>
        </div>
      </li>
    {/each}
  </ul>
</CollapsibleSection>
