import type { VaultStore } from "$lib/features/vault";
import type { McpService } from "$lib/features/mcp";
import type { UIStore } from "$lib/app";

/**
 * The server runs with the setting on or off, because the app's own agents use
 * it. The backend refuses external clients while the setting is off. A start
 * keeps a server that runs, so each vault and each change of the setting tries a
 * failed port again.
 */
export function create_mcp_autostart_reactor(
  vault_store: VaultStore,
  ui_store: UIStore,
  mcp_service: McpService,
): () => void {
  return $effect.root(() => {
    const vault_id = $derived(vault_store.vault?.id);
    const enabled = $derived(ui_store.editor_settings.mcp_enabled);

    $effect(() => {
      void vault_id;
      void enabled;
      void mcp_service.start();
    });
  });
}
