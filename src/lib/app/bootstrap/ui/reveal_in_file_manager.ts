import { ACTION_IDS } from "$lib/app";
import type { AppContext } from "$lib/app/di/create_app_context";

export function reveal_in_file_manager(
  { stores, action_registry }: Pick<AppContext, "stores" | "action_registry">,
  path: string,
) {
  const vault_path = stores.vault.vault?.path;
  if (!vault_path) return;
  const absolute = path.startsWith("/") ? path : `${vault_path}/${path}`;
  void action_registry.execute(
    ACTION_IDS.shell_reveal_in_file_manager,
    absolute,
  );
}
