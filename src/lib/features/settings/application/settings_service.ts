import type { VaultSettingsPort } from "$lib/features/vault";
import type { SettingsPort } from "$lib/features/settings/ports";
import type { VaultStore } from "$lib/features/vault";
import type { OpStore } from "$lib/app";
import type { EditorSettings } from "$lib/shared/types/editor_settings";
import type { VaultId } from "$lib/shared/types/ids";
import type {
  SettingsLoadResult,
  SettingsSaveResult,
} from "$lib/features/settings/types/settings_service_result";
import {
  SETTINGS_KEY,
  GLOBAL_ONLY_SETTING_KEYS,
  omit_global_only_keys,
  apply_global_only_overrides,
} from "$lib/shared/types/editor_settings";
import { error_message } from "$lib/shared/utils/error_message";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("settings_service");

const RECENT_COMMAND_IDS_KEY = "recent_command_ids";
const SETTINGS_NOT_LOADED =
  "The settings did not load, so nothing was saved. Close Settings, then open it again.";
const WELCOME_STATE_KEY = "welcome_state_v1";
export const WELCOME_STATE_VERSION = 1;

export type WelcomeState = {
  seen_version: number;
  dismissed_at_ms: number | null;
};

const DEFAULT_WELCOME_STATE: WelcomeState = {
  seen_version: 0,
  dismissed_at_ms: null,
};

function sanitize_vault_scoped_settings(value: unknown): {
  settings: Record<string, unknown> | null;
  had_global_keys: boolean;
} {
  if (!value || typeof value !== "object") {
    return { settings: null, had_global_keys: false };
  }
  const record = value as Record<string, unknown>;
  const cleaned = omit_global_only_keys(record);
  const had_global_keys =
    Object.keys(cleaned).length < Object.keys(record).length;
  return { settings: cleaned, had_global_keys };
}

function parse_welcome_state(value: unknown): WelcomeState {
  if (!value || typeof value !== "object") {
    return { ...DEFAULT_WELCOME_STATE };
  }
  const record = value as Record<string, unknown>;
  const seen_version =
    typeof record.seen_version === "number" &&
    Number.isFinite(record.seen_version)
      ? record.seen_version
      : 0;
  const dismissed_at_ms =
    typeof record.dismissed_at_ms === "number" &&
    Number.isFinite(record.dismissed_at_ms)
      ? record.dismissed_at_ms
      : null;
  return { seen_version, dismissed_at_ms };
}

// Each set_setting is a full read-parse-rewrite of settings.json behind one
// process-wide lock, so writing all 89 global-only keys on every save cost
// ~1s per unrelated settings change. Only keys whose value actually moved
// since the last load or successful write are sent.
function serialize_setting(value: unknown): string {
  return JSON.stringify(value ?? null);
}

export class SettingsService {
  private readonly saved_global_values = new Map<string, string>();
  private last_load: "none" | "loaded" | "failed" = "none";

  constructor(
    private readonly vault_settings_port: VaultSettingsPort,
    private readonly settings_port: SettingsPort,
    private readonly vault_store: VaultStore,
    private readonly op_store: OpStore,
    private readonly now_ms: () => number,
  ) {}

  private get_active_vault_id(): VaultId | null {
    return this.vault_store.vault?.id ?? null;
  }

  private start_operation(operation_key: string): void {
    this.op_store.start(operation_key, this.now_ms());
  }

  private succeed_operation(operation_key: string): void {
    this.op_store.succeed(operation_key);
  }

  private fail_operation(
    operation_key: string,
    log_message: string,
    error: unknown,
  ): string {
    const message = error_message(error);
    log.error(log_message, { error: message });
    this.op_store.fail(operation_key, message);
    return message;
  }

  async load_settings(
    current_settings: EditorSettings,
  ): Promise<SettingsLoadResult> {
    const vault_id = this.get_active_vault_id();

    this.start_operation("settings.load");

    try {
      const stored_raw = vault_id
        ? await this.vault_settings_port.get_vault_setting<unknown>(
            vault_id,
            SETTINGS_KEY,
          )
        : null;
      const { settings: stored, had_global_keys } =
        sanitize_vault_scoped_settings(stored_raw);
      const merged = stored
        ? { ...current_settings, ...stored }
        : { ...current_settings };
      const get_setting = (k: string) =>
        this.settings_port.get_setting<unknown>(k);
      const settings = await apply_global_only_overrides(merged, get_setting);
      if (vault_id && stored && had_global_keys) {
        await this.vault_settings_port.set_vault_setting(
          vault_id,
          SETTINGS_KEY,
          stored,
        );
      }
      this.remember_global_values(settings);
      this.last_load = "loaded";
      this.succeed_operation("settings.load");
      return {
        status: "success",
        settings,
      };
    } catch (error) {
      this.last_load = "failed";
      const message = this.fail_operation(
        "settings.load",
        "Load settings failed",
        error,
      );
      return {
        status: "failed",
        settings: current_settings,
        error: message,
      };
    }
  }

  private remember_global_values(settings: EditorSettings): void {
    for (const key of GLOBAL_ONLY_SETTING_KEYS) {
      this.saved_global_values.set(key, serialize_setting(settings[key]));
    }
  }

  private async save_global_only_settings(
    settings: EditorSettings,
  ): Promise<void> {
    const changed = GLOBAL_ONLY_SETTING_KEYS.map((key) => ({
      key,
      value: settings[key],
      serialized: serialize_setting(settings[key]),
    })).filter(
      ({ key, serialized }) => this.saved_global_values.get(key) !== serialized,
    );

    if (changed.length === 0) {
      return;
    }

    const outcomes = await Promise.all(
      changed.map(async ({ key, value, serialized }) => {
        try {
          await this.settings_port.set_setting(key, value);
          this.saved_global_values.set(key, serialized);
          return null;
        } catch (error) {
          this.saved_global_values.delete(key);
          return { key, reason: error_message(error) };
        }
      }),
    );
    const failures = outcomes.filter((outcome) => outcome !== null);
    if (failures.length === 0) {
      return;
    }
    log.error("Global-only settings failed to save", {
      failures: failures
        .map(({ key, reason }) => `${key}: ${reason}`)
        .join("; "),
    });
    const failed_keys = failures.map(({ key }) => key);
    throw new Error(`These settings did not save: ${failed_keys.join(", ")}`);
  }

  async save_settings(settings: EditorSettings): Promise<SettingsSaveResult> {
    const vault_id = this.get_active_vault_id();

    // With no vault, only `load_settings` reads the app-wide values. Until it
    // succeeds, `settings` holds defaults that would replace the stored ones.
    if (!vault_id && this.last_load === "none") return { status: "skipped" };

    this.start_operation("settings.save");

    try {
      if (!vault_id && this.last_load === "failed") {
        throw new Error(SETTINGS_NOT_LOADED);
      }
      if (vault_id && this.vault_store.is_vault_mode) {
        const vault_scoped = omit_global_only_keys(
          settings as unknown as Record<string, unknown>,
        );
        await this.vault_settings_port.set_vault_setting(
          vault_id,
          SETTINGS_KEY,
          vault_scoped,
        );
      }
      await this.save_global_only_settings(settings);
      this.succeed_operation("settings.save");
      return { status: "success" };
    } catch (error) {
      const message = this.fail_operation(
        "settings.save",
        "Save settings failed",
        error,
      );
      return {
        status: "failed",
        error: message,
      };
    }
  }

  async load_welcome_state(): Promise<WelcomeState> {
    try {
      const stored =
        await this.settings_port.get_setting<unknown>(WELCOME_STATE_KEY);
      return parse_welcome_state(stored);
    } catch (error) {
      log.error("Load welcome state failed", {
        error: error_message(error),
      });
      return { ...DEFAULT_WELCOME_STATE };
    }
  }

  async mark_welcome_seen(): Promise<void> {
    try {
      await this.settings_port.set_setting(WELCOME_STATE_KEY, {
        seen_version: WELCOME_STATE_VERSION,
        dismissed_at_ms: this.now_ms(),
      });
    } catch (error) {
      log.error("Save welcome state failed", {
        error: error_message(error),
      });
    }
  }

  async load_recent_command_ids(): Promise<string[]> {
    try {
      const stored = await this.settings_port.get_setting<unknown>(
        RECENT_COMMAND_IDS_KEY,
      );
      if (!stored || !Array.isArray(stored)) return [];
      return stored.filter(
        (entry): entry is string => typeof entry === "string",
      );
    } catch (error) {
      log.error("Load recent command IDs failed", {
        error: error_message(error),
      });
      return [];
    }
  }

  async save_recent_command_ids(ids: string[]): Promise<void> {
    try {
      await this.settings_port.set_setting(RECENT_COMMAND_IDS_KEY, ids);
    } catch (error) {
      log.error("Save recent command IDs failed", {
        error: error_message(error),
      });
    }
  }

  async load_pane_size(key: string): Promise<number | null> {
    try {
      const stored = await this.settings_port.get_setting<unknown>(key);
      if (typeof stored !== "number" || !Number.isFinite(stored)) return null;
      return stored;
    } catch (error) {
      log.error("Load pane size failed", {
        key,
        error: error_message(error),
      });
      return null;
    }
  }

  async save_pane_size(key: string, size: number): Promise<void> {
    try {
      await this.settings_port.set_setting(key, size);
    } catch (error) {
      log.error("Save pane size failed", {
        key,
        error: error_message(error),
      });
    }
  }

  reset_load_operation() {
    this.op_store.reset("settings.load");
  }

  reset_save_operation() {
    this.op_store.reset("settings.save");
  }
}
