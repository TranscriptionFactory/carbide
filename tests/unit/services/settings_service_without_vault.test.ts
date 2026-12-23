import { describe, expect, it, vi } from "vitest";
import { SettingsService } from "$lib/features/settings";
import { VaultStore } from "$lib/features/vault";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";

function create_service(stored: Record<string, unknown> = {}) {
  const vault_settings_port = {
    get_vault_setting: vi.fn(),
    set_vault_setting: vi.fn(),
  };
  const settings_port = {
    get_setting: vi.fn((key: string) => Promise.resolve(stored[key] ?? null)),
    set_setting: vi.fn().mockResolvedValue(undefined),
  };
  const op_store = new OpStore();
  const service = new SettingsService(
    vault_settings_port as never,
    settings_port as never,
    new VaultStore(),
    op_store,
    () => 1,
  );
  return { service, vault_settings_port, settings_port, op_store };
}

describe("SettingsService with no vault open", () => {
  it("loads the stored app-wide values", async () => {
    const { service, vault_settings_port } = create_service({
      terminal_font_size_px: 19,
    });
    const result = await service.load_settings({ ...DEFAULT_EDITOR_SETTINGS });

    expect(result.status).toBe("success");
    expect(result.settings.terminal_font_size_px).toBe(19);
    expect(vault_settings_port.get_vault_setting).not.toHaveBeenCalled();
  });

  it("saves only the app-wide values that changed", async () => {
    const { service, vault_settings_port, settings_port } = create_service();
    const { settings } = await service.load_settings({
      ...DEFAULT_EDITOR_SETTINGS,
    });
    const result = await service.save_settings({
      ...settings,
      terminal_font_size_px: 21,
      ignored_folders: ["build"],
    });

    expect(result.status).toBe("success");
    expect(settings_port.set_setting.mock.calls).toEqual([
      ["terminal_font_size_px", 21],
    ]);
    expect(vault_settings_port.set_vault_setting).not.toHaveBeenCalled();
  });

  it("reports a failed write", async () => {
    const { service, settings_port, op_store } = create_service();
    const { settings } = await service.load_settings({
      ...DEFAULT_EDITOR_SETTINGS,
    });
    settings_port.set_setting.mockRejectedValue(new Error("disk full"));
    const result = await service.save_settings({
      ...settings,
      terminal_font_size_px: 21,
    });

    expect(result.status).toBe("failed");
    expect(op_store.get("settings.save").status).toBe("error");
  });

  it("writes nothing after a failed load and says so", async () => {
    const { service, settings_port, op_store } = create_service();
    settings_port.get_setting.mockRejectedValue(new Error("read failed"));
    const { status, settings } = await service.load_settings({
      ...DEFAULT_EDITOR_SETTINGS,
    });
    expect(status).toBe("failed");

    const result = await service.save_settings({
      ...settings,
      terminal_font_size_px: 21,
    });

    expect(settings_port.set_setting).not.toHaveBeenCalled();
    expect(result.status).toBe("failed");
    expect(op_store.get("settings.save").error).toContain(
      "The settings did not load",
    );
  });

  it("writes nothing when a later load fails", async () => {
    const { service, settings_port } = create_service();
    await service.load_settings({ ...DEFAULT_EDITOR_SETTINGS });
    settings_port.get_setting.mockRejectedValue(new Error("read failed"));
    await service.load_settings({ ...DEFAULT_EDITOR_SETTINGS });

    await service.save_settings({
      ...DEFAULT_EDITOR_SETTINGS,
      terminal_font_size_px: 21,
    });

    expect(settings_port.set_setting).not.toHaveBeenCalled();
  });

  it("saves again after a load succeeds", async () => {
    const { service, settings_port } = create_service();
    settings_port.get_setting.mockRejectedValueOnce(new Error("read failed"));
    await service.load_settings({ ...DEFAULT_EDITOR_SETTINGS });
    const { settings } = await service.load_settings({
      ...DEFAULT_EDITOR_SETTINGS,
    });

    const result = await service.save_settings({
      ...settings,
      terminal_font_size_px: 21,
    });

    expect(result.status).toBe("success");
    expect(settings_port.set_setting.mock.calls).toEqual([
      ["terminal_font_size_px", 21],
    ]);
  });

  it("skips a save that comes before any load", async () => {
    const { service, settings_port, op_store } = create_service();

    const result = await service.save_settings({
      ...DEFAULT_EDITOR_SETTINGS,
      source_editor_line_numbers: true,
    });

    expect(result.status).toBe("skipped");
    expect(settings_port.set_setting).not.toHaveBeenCalled();
    expect(op_store.get("settings.save").error).toBeNull();
  });
});
