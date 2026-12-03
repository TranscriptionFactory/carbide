import app_menu from "$lib/features/hotkey/domain/app_menu.json";
import type { HotkeyConfig } from "$lib/features/hotkey/types/hotkey_config";

export type AppMenuItem =
  | { kind: "action"; id: string; label: string }
  | { kind: "separator" }
  | { kind: "native"; role: string };

export type AppSubmenu = {
  label: string;
  items: AppMenuItem[];
};

export type MenuAccelerators = Record<string, string>;

export const APP_MENU = app_menu as AppSubmenu[];

export function app_menu_action_ids(): string[] {
  return APP_MENU.flatMap((submenu) =>
    submenu.items.flatMap((item) => (item.kind === "action" ? [item.id] : [])),
  );
}

export function build_menu_accelerators(
  config: HotkeyConfig,
): MenuAccelerators {
  const menu_action_ids = new Set(app_menu_action_ids());
  const accelerators: MenuAccelerators = {};
  for (const binding of config.bindings) {
    if (binding.key === null) continue;
    if (!menu_action_ids.has(binding.action_id)) continue;
    accelerators[binding.action_id] = binding.key;
  }
  return accelerators;
}
