import {
  DEFAULT_HOTKEYS,
  hotkey_label_for_action,
  type HotkeyConfig,
} from "$lib/features/hotkey";

export function reactive_hotkeys() {
  let config = $state.raw<HotkeyConfig>({ bindings: DEFAULT_HOTKEYS });
  return {
    label: (action_id: string) => hotkey_label_for_action(config, action_id),
    bind(action_id: string, key: string | null) {
      config = {
        bindings: config.bindings.map((binding) =>
          binding.action_id === action_id ? { ...binding, key } : binding,
        ),
      };
    },
  };
}
