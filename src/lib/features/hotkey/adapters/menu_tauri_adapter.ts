import type { MenuPort } from "$lib/features/hotkey/ports";
import type { MenuAccelerators } from "$lib/features/hotkey/domain/app_menu";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";
import { is_tauri } from "$lib/shared/utils/detect_platform";

export function create_menu_tauri_adapter(): MenuPort {
  return {
    async set_menu_accelerators(
      accelerators: MenuAccelerators,
      recording: boolean,
    ): Promise<void> {
      if (!is_tauri) return;
      await tauri_invoke<null>("set_menu_accelerators", {
        accelerators,
        recording,
      });
    },
  };
}
