import type { MenuAccelerators } from "$lib/features/hotkey/domain/app_menu";

export interface MenuPort {
  set_menu_accelerators(
    accelerators: MenuAccelerators,
    recording: boolean,
  ): Promise<void>;
}
