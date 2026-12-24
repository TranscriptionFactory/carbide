import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  close_top_dialog,
  is_dialog_open_besides_omnibar,
} from "$lib/app/orchestration/blocking_dialog";
import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { is_tauri } from "$lib/shared/utils/detect_platform";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("menu_action_reactor");

function handle_menu_action(
  action_id: string,
  on_menu_action: (action_id: string) => void,
  ui_store: UIStore,
): void {
  if (
    action_id === ACTION_IDS.window_open_new ||
    !is_dialog_open_besides_omnibar(ui_store)
  ) {
    on_menu_action(action_id);
    return;
  }
  if (action_id === ACTION_IDS.tab_close) close_top_dialog(ui_store);
}

export function create_menu_action_reactor(
  on_menu_action: (action_id: string) => void,
  ui_store: UIStore,
): () => void {
  if (!is_tauri) {
    return () => {};
  }

  let unlisten: (() => void) | null = null;
  let cancelled = false;

  // Listening on this window rather than globally: a global listener also
  // receives the events Rust addresses to another window.
  void getCurrentWebviewWindow()
    .listen<string>("menu-action", (event) => {
      if (cancelled) return;
      log.info("Received menu-action event", { action_id: event.payload });
      handle_menu_action(event.payload, on_menu_action, ui_store);
    })
    .then((fn) => {
      if (cancelled) {
        try {
          void Promise.resolve(fn()).catch(() => {});
        } catch {
          // Listener may already have been unregistered
        }
      } else {
        unlisten = fn;
      }
    });

  return () => {
    cancelled = true;
    if (unlisten) {
      const fn = unlisten;
      unlisten = null;
      try {
        void Promise.resolve(fn()).catch(() => {});
      } catch {
        // Listener may already have been unregistered
      }
    }
  };
}
