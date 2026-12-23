import type { SettingsPort } from "$lib/features/settings";
import type { MenuPort } from "$lib/features/hotkey/ports";
import { build_menu_accelerators } from "$lib/features/hotkey/domain/app_menu";
import type { OpStore } from "$lib/app";
import type {
  HotkeyBinding,
  HotkeyConfig,
  HotkeyConflict,
  HotkeyOverride,
  HotkeyPhase,
} from "$lib/features/hotkey/types/hotkey_config";
import { migrate_hotkey_overrides } from "$lib/features/hotkey/domain/hotkey_overrides_migration";
import { error_message } from "$lib/shared/utils/error_message";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("hotkey_service");

const HOTKEY_OVERRIDES_KEY = "hotkey_overrides";

function is_hotkey_override(entry: unknown): entry is HotkeyOverride {
  if (typeof entry !== "object" || entry === null) return false;
  if (!("action_id" in entry)) return false;
  if (!("key" in entry)) return false;

  const candidate = entry as Record<string, unknown>;
  if (typeof candidate.action_id !== "string") return false;
  return typeof candidate.key === "string" || candidate.key === null;
}

export class HotkeyService {
  private menu_sync: Promise<void> = Promise.resolve();

  constructor(
    private readonly settings_port: SettingsPort,
    private readonly op_store: OpStore,
    private readonly now_ms: () => number,
    private readonly menu_port: MenuPort,
  ) {}

  // One call at a time: the backend can handle two pending calls in either
  // order, and a late "recording" would leave the menu without accelerators.
  sync_menu_accelerators(
    config: HotkeyConfig,
    recording: boolean,
  ): Promise<void> {
    this.menu_sync = this.menu_sync.then(() =>
      this.push_menu_accelerators(config, recording),
    );
    return this.menu_sync;
  }

  private async push_menu_accelerators(
    config: HotkeyConfig,
    recording: boolean,
  ): Promise<void> {
    try {
      await this.menu_port.set_menu_accelerators(
        build_menu_accelerators(config),
        recording,
      );
    } catch (error) {
      log.error("Sync menu accelerators failed", {
        error: error_message(error),
      });
    }
  }

  async load_hotkey_overrides(): Promise<HotkeyOverride[]> {
    try {
      const stored =
        await this.settings_port.get_setting<unknown>(HOTKEY_OVERRIDES_KEY);
      if (!stored || !Array.isArray(stored)) return [];
      const overrides = stored.filter(is_hotkey_override);
      // Renamed action ids migrate in place; the re-save makes it one-time
      // rather than on every load forever.
      const migration = migrate_hotkey_overrides(overrides);
      if (migration.changed) {
        await this.save_hotkey_overrides(migration.overrides);
      }
      return migration.overrides;
    } catch (error) {
      log.error("Load hotkey overrides failed", {
        error: error_message(error),
      });
      return [];
    }
  }

  async save_hotkey_overrides(overrides: HotkeyOverride[]): Promise<void> {
    try {
      await this.settings_port.set_setting(HOTKEY_OVERRIDES_KEY, overrides);
    } catch (error) {
      log.error("Save hotkey overrides failed", {
        error: error_message(error),
      });
    }
  }

  merge_config(
    defaults: HotkeyBinding[],
    overrides: HotkeyOverride[],
  ): HotkeyConfig {
    const overrides_by_action_id = new Map(
      overrides.map((override) => [override.action_id, override] as const),
    );
    const known_ids = new Set(defaults.map((binding) => binding.action_id));
    const user_keys = new Set(
      overrides
        .filter((override) => known_ids.has(override.action_id))
        .map((override) => override.key),
    );
    const bindings = defaults.map((binding) => {
      const override = overrides_by_action_id.get(binding.action_id);
      if (override) return { ...binding, key: override.key };
      return user_keys.has(binding.key) ? { ...binding, key: null } : binding;
    });

    return { bindings };
  }

  detect_conflict(
    key: string,
    phase: HotkeyPhase,
    exclude_action_id: string,
    config: HotkeyConfig,
  ): HotkeyConflict | null {
    const conflicting_binding = config.bindings.find(
      (binding) =>
        binding.key === key &&
        binding.phase === phase &&
        binding.action_id !== exclude_action_id,
    );
    if (!conflicting_binding) return null;

    return {
      key,
      existing_action_id: conflicting_binding.action_id,
      existing_label: conflicting_binding.label,
    };
  }
}
