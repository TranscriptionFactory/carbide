import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import type { NavigationEntry } from "$lib/features/tab/types/tab";
import {
  step_index,
  type NavigationDirection,
} from "$lib/shared/utils/navigation_history";

export function register_navigation_history_actions(
  input: ActionRegistrationInput,
) {
  const { registry, stores } = input;

  function is_tab_open(entry: NavigationEntry): boolean {
    return stores.tab.tabs.some((tab) => tab.id === entry.tab_id);
  }

  function can_reopen(entry: NavigationEntry): boolean {
    const note_path = entry.note_path;
    if (note_path === null) return false;
    return stores.notes.notes.some((note) => note.path === note_path);
  }

  async function visit(entry: NavigationEntry): Promise<boolean> {
    if (is_tab_open(entry)) {
      await registry.execute(ACTION_IDS.tab_activate, entry.tab_id);
    } else if (can_reopen(entry)) {
      await registry.execute(ACTION_IDS.note_open, {
        note_path: entry.note_path,
        cleanup_if_missing: false,
      });
    }
    return stores.tab.active_tab_id === entry.tab_id;
  }

  async function navigate(direction: NavigationDirection) {
    for (;;) {
      const history = stores.tab.navigation_history;
      const origin_index = history.index;
      const origin_tab_id = stores.tab.active_tab_id;
      const target_index = step_index(history, direction);
      if (target_index === null) return;
      const entry = history.entries[target_index];
      if (!entry) return;

      stores.tab.move_navigation_cursor(target_index);
      if (await visit(entry)) return;
      if (stores.tab.active_tab_id !== origin_tab_id) return;

      stores.tab.move_navigation_cursor(origin_index);
      stores.tab.remove_navigation_entry(target_index);
    }
  }

  registry.register({
    id: ACTION_IDS.navigation_back,
    label: "Go Back",
    when: () => step_index(stores.tab.navigation_history, -1) !== null,
    execute: () => navigate(-1),
  });

  registry.register({
    id: ACTION_IDS.navigation_forward,
    label: "Go Forward",
    when: () => step_index(stores.tab.navigation_history, 1) !== null,
    execute: () => navigate(1),
  });
}
