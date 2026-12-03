import { untrack } from "svelte";
import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { SETTINGS_TAB_ID, type TabStore } from "$lib/features/tab";

export function create_settings_tab_lifecycle_reactor(
  ui_store: UIStore,
  tab_store: TabStore,
  action_registry: ActionRegistry,
): () => void {
  return $effect.root(() => {
    $effect(() => {
      const dirty = ui_store.settings_draft_dirty;
      untrack(() => {
        tab_store.set_dirty(SETTINGS_TAB_ID, dirty);
      });
    });

    const has_settings_tab = $derived(
      tab_store.tabs.some((tab) => tab.kind === "settings"),
    );
    let had_settings_tab = false;

    $effect(() => {
      const tab_open = has_settings_tab;
      const tab_closed = had_settings_tab && !tab_open;
      had_settings_tab = tab_open;
      if (tab_closed && untrack(() => ui_store.settings_dialog.draft_loaded)) {
        void action_registry.execute(ACTION_IDS.settings_close);
      }
    });
  });
}
