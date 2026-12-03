import { describe, expect, it, vi } from "vitest";
import { VaultService } from "$lib/features/vault/application/vault_service";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { as_vault_id } from "$lib/shared/types/ids";

type SettingsLoader = {
  load_editor_settings(
    vault_id: ReturnType<typeof as_vault_id>,
  ): Promise<Record<string, unknown>>;
};

function create_service(stored: Record<string, unknown>) {
  const settings_port = {
    get_setting: vi.fn().mockResolvedValue(null),
    set_setting: vi.fn(),
  };
  const vault_settings_port = {
    get_vault_setting: vi.fn().mockResolvedValue(stored),
    set_vault_setting: vi.fn().mockResolvedValue(undefined),
    delete_vault_setting: vi.fn(),
  };
  return new VaultService(
    {} as never,
    {} as never,
    {} as never,
    settings_port as never,
    vault_settings_port as never,
    new VaultStore(),
    new NotesStore(),
    new EditorStore(),
    new OpStore(),
    new SearchStore(),
    () => 1,
  ) as unknown as SettingsLoader;
}

describe("retired layout_preset setting", () => {
  it.each(["spotlight", "theater", "auto", "default"])(
    "drops a stored layout_preset of %s on load",
    async (layout_preset) => {
      const service = create_service({
        layout_preset,
        show_hidden_files: true,
      });

      const settings = await service.load_editor_settings(as_vault_id("v1"));

      expect(settings).not.toHaveProperty("layout_preset");
      expect(settings.show_hidden_files).toBe(true);
    },
  );
});

describe("retired outline_mode setting", () => {
  it.each(["rail", "docked"])(
    "drops a stored outline_mode of %s on load",
    async (outline_mode) => {
      const service = create_service({
        outline_mode,
        show_hidden_files: true,
      });

      const settings = await service.load_editor_settings(as_vault_id("v1"));

      expect(settings).not.toHaveProperty("outline_mode");
      expect(settings.show_hidden_files).toBe(true);
    },
  );
});
