import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";

const OPEN_MODAL = '[aria-modal="true"][data-state="open"]';

function is_modal_open(selector: string): boolean {
  return document.querySelector(selector) !== null;
}

// Every bits-ui dialog carries these attributes, so a new dialog holds the
// global hotkeys with no entry here. The native file dialog has no element.
export function is_blocking_dialog_open(ui_store: UIStore): boolean {
  return ui_store.system_dialog_open || is_modal_open(OPEN_MODAL);
}

// The omnibar is a modal that lets the app actions run.
export function is_dialog_open_besides_omnibar(ui_store: UIStore): boolean {
  if (!ui_store.omnibar.open) return is_blocking_dialog_open(ui_store);
  return (
    ui_store.system_dialog_open || is_modal_open(`${OPEN_MODAL}:not(.Omnibar)`)
  );
}

// bits-ui gives Escape to the top dialog only, so its own cancel path runs. The
// event does not bubble: the window handlers of the page must not see it.
export function close_top_dialog(ui_store: UIStore): void {
  if (ui_store.system_dialog_open || ui_store.hotkey_recorder.open) return;
  document.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", cancelable: true }),
  );
}
