import { untrack } from "svelte";
import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { ToolchainService } from "$lib/features/toolchain";

export function create_toolchain_lifecycle_reactor(
  ui_store: UIStore,
  toolchain_service: ToolchainService,
): () => void {
  const stop = $effect.root(() => {
    const tools_shown = $derived(
      ui_store.settings_dialog.open &&
        ui_store.settings_dialog.active_category === "tools",
    );

    $effect(() => {
      if (tools_shown) {
        untrack(() => void toolchain_service.load());
      }
    });
  });

  return stop;
}
