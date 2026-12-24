import type { EditorSettings } from "$lib/shared/types/editor_settings";
import type {
  SettingControl,
  SettingEntry,
  SettingOption,
} from "$lib/features/settings/domain/settings_schema";

type SelectControl = Extract<SettingControl, { kind: "select" }>;
type SliderControl = Extract<SettingControl, { kind: "slider" }>;

export function is_setting_enabled(
  setting: SettingEntry,
  settings: EditorSettings,
): boolean {
  return setting.enabled_when?.(settings) ?? true;
}

export function setting_disabled_hint(
  setting: SettingEntry,
  settings: EditorSettings,
): string | null {
  if (is_setting_enabled(setting, settings)) return null;
  const hint = setting.disabled_hint;
  if (hint === undefined) return null;
  return typeof hint === "function" ? hint(settings) : hint;
}

export function setting_notice(
  setting: SettingEntry,
  settings: EditorSettings,
): string | null {
  if (!is_setting_enabled(setting, settings)) return null;
  return setting.notice?.(settings) ?? null;
}

export function setting_options(
  control: SelectControl,
  settings: EditorSettings,
): readonly SettingOption[] {
  return typeof control.options === "function"
    ? control.options(settings)
    : control.options;
}

export function slider_display_value(
  control: SliderControl,
  stored: number,
): number {
  return stored * control.scale;
}

export function slider_stored_value(
  control: SliderControl,
  displayed: number,
): number {
  const precision = 10 ** control.decimals;
  return Math.round(displayed * precision) / precision / control.scale;
}
