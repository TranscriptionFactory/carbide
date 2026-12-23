import type {
  EditorSettings,
  SettingsCategory,
} from "$lib/shared/types/editor_settings";

export type SettingKey = keyof EditorSettings;

type KeysOf<T> = {
  [K in SettingKey]-?: EditorSettings[K] extends T ? K : never;
}[SettingKey];

export type SettingOption<V = unknown> = { value: V; label: string };

export type SettingOptions<V = unknown> =
  | readonly SettingOption<V>[]
  | ((settings: EditorSettings) => readonly SettingOption<V>[]);

export const SETTINGS_SLOT_IDS = [
  "theme",
  "sidebar_views",
  "ignored_folders",
  "smart_link_rules",
  "rebuild_embeddings",
  "embedding_model_cache",
  "ai_providers",
  "ai_inline_commands",
  "ai_question_recipes",
  "ai_permission_grants",
  "mcp_server",
  "hotkeys",
  "git_remote_url",
  "installed_tools",
  "lsp_config_file",
  "disk_usage",
  "orphaned_databases",
  "rebuild_search_index",
  "asset_cache",
] as const;

export type SettingsSlotId = (typeof SETTINGS_SLOT_IDS)[number];

export type SettingControl =
  | { kind: "toggle" }
  | { kind: "select"; options: SettingOptions; width: string }
  | {
      kind: "slider";
      min: number;
      max: number;
      step: number;
      unit: string;
      scale: number;
      decimals: number;
    }
  | {
      kind: "text";
      placeholder: string | ((settings: EditorSettings) => string);
      width: string;
    }
  | { kind: "textarea"; placeholder: string }
  | { kind: "slot"; slot: SettingsSlotId };

export type SettingPredicate = (settings: EditorSettings) => boolean;

type SettingCopy = {
  section: string;
  label: string;
  description: string;
  keywords: string[];
};

type SettingBehavior = {
  enabled_when?: SettingPredicate;
  disabled_hint?: string | ((settings: EditorSettings) => string);
  notice?: (settings: EditorSettings) => string | null;
  resettable?: boolean;
};

export type SettingEntry = SettingCopy &
  SettingBehavior & {
    id: string;
    key?: SettingKey;
    vault_scoped?: boolean;
    control: SettingControl;
  };

export type SettingsGroup = {
  id: SettingsCategory;
  label: string;
  sections: readonly string[];
  entries: readonly SettingEntry[];
};

export type CatalogSetting = SettingEntry & {
  group: SettingsCategory;
  group_label: string;
};

type KeyedInput = SettingCopy & SettingBehavior;

export function toggle(key: KeysOf<boolean>, input: KeyedInput): SettingEntry {
  return { ...input, id: key, key, control: { kind: "toggle" } };
}

export function select<K extends SettingKey>(
  key: K,
  input: KeyedInput & {
    options: SettingOptions<EditorSettings[K]>;
    width?: string;
  },
): SettingEntry {
  const { options, width = "w-32", ...rest } = input;
  return { ...rest, id: key, key, control: { kind: "select", options, width } };
}

export function slider(
  key: KeysOf<number>,
  input: KeyedInput & {
    min: number;
    max: number;
    step: number;
    unit?: string;
    scale?: number;
    decimals?: number;
  },
): SettingEntry {
  const { min, max, step, unit = "", scale = 1, decimals = 0, ...rest } = input;
  return {
    ...rest,
    id: key,
    key,
    control: { kind: "slider", min, max, step, unit, scale, decimals },
  };
}

export function text(
  key: KeysOf<string>,
  input: KeyedInput & {
    placeholder?: string | ((settings: EditorSettings) => string);
    width?: string;
  },
): SettingEntry {
  const { placeholder = "", width = "w-48", ...rest } = input;
  return {
    ...rest,
    id: key,
    key,
    control: { kind: "text", placeholder, width },
  };
}

export function textarea(
  key: KeysOf<string>,
  input: KeyedInput & { placeholder?: string },
): SettingEntry {
  const { placeholder = "", ...rest } = input;
  return { ...rest, id: key, key, control: { kind: "textarea", placeholder } };
}

export function slot(
  slot_id: SettingsSlotId,
  input: SettingCopy & { key?: SettingKey; vault_scoped?: boolean },
): SettingEntry {
  return { ...input, id: slot_id, control: { kind: "slot", slot: slot_id } };
}

export function numeric_options<const N extends number>(
  values: readonly N[],
  label: (value: N) => string = String,
): SettingOption<N>[] {
  return values.map((value) => ({ value, label: label(value) }));
}
