import type { UIStore } from "$lib/app";
import type { HotkeyService } from "$lib/features/hotkey";

export function create_menu_accelerators_reactor(
  ui_store: UIStore,
  hotkey_service: HotkeyService,
): () => void {
  return $effect.root(() => {
    const recording = $derived(ui_store.hotkey_recorder.open);
    $effect(() => {
      const config = ui_store.hotkeys_config;
      if (config.bindings.length === 0) return;
      void hotkey_service.sync_menu_accelerators(config, recording);
    });
  });
}
