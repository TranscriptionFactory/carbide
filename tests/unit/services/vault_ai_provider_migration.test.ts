import { describe, expect, it, vi } from "vitest";
import { VaultService } from "$lib/features/vault/application/vault_service";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { as_vault_id, as_vault_path } from "$lib/shared/types/ids";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type { Vault, VaultMode } from "$lib/shared/types/vault";

function cli_provider(id: string, args: string[]): AiProviderConfig {
  return { id, name: id, transport: { kind: "cli", command: id, args } };
}

const STORED_PROVIDERS = [
  cli_provider("pi", ["-p"]),
  cli_provider("ollama", ["run", "{model}"]),
];

const MIGRATED_ARGS = [
  ["-p", "--no-tools"],
  ["run", "--hidethinking", "{model}"],
];

function create_harness(mode: VaultMode, global: Record<string, unknown>) {
  const vault: Vault = {
    id: as_vault_id("v1"),
    name: "V1",
    path: as_vault_path("/v1"),
    created_at: 1,
    mode,
  };
  const settings_port = {
    get_setting: vi.fn((key: string) => Promise.resolve(global[key] ?? null)),
    set_setting: vi.fn().mockResolvedValue(undefined),
  };
  const vault_store = new VaultStore();
  vault_store.set_vault(vault);
  const service = new VaultService(
    { list_vaults: vi.fn().mockResolvedValue([vault]) } as never,
    {} as never,
    {} as never,
    settings_port as never,
    {
      get_vault_setting: vi.fn().mockResolvedValue(null),
      set_vault_setting: vi.fn().mockResolvedValue(undefined),
      delete_vault_setting: vi.fn(),
    } as never,
    vault_store,
    new NotesStore(),
    new EditorStore(),
    new OpStore(),
    new SearchStore(),
    () => 1,
  );
  return { service, settings_port };
}

async function load_settings(service: VaultService) {
  const result = await service.initialize({
    reset_app_state: false,
    bootstrap_default_vault_path: null,
  });
  if (result.status !== "ready" || !result.editor_settings) {
    throw new Error(`settings did not load: ${JSON.stringify(result)}`);
  }
  return result.editor_settings;
}

function args_of(providers: AiProviderConfig[]) {
  return providers.map(({ transport }) =>
    transport.kind === "cli" ? transport.args : null,
  );
}

describe("AI provider migration without saved vault settings", () => {
  it.each<[string, VaultMode]>([
    ["a browsed folder", "browse"],
    ["a vault with no saved settings", "vault"],
  ])("migrates and saves the stored providers for %s", async (_, mode) => {
    const { service, settings_port } = create_harness(mode, {
      ai_providers: STORED_PROVIDERS,
      ai_default_provider_id: "pi",
    });

    const settings = await load_settings(service);

    expect(args_of(settings.ai_providers)).toEqual(MIGRATED_ARGS);
    expect(settings.ai_default_provider_id).toBe("pi");
    expect(settings_port.set_setting).toHaveBeenCalledWith(
      "ai_providers",
      settings.ai_providers,
    );
  });

  it.each<[string, VaultMode]>([
    ["a browsed folder", "browse"],
    ["a vault with no saved settings", "vault"],
  ])("saves nothing for %s when no provider is stored", async (_, mode) => {
    const { service, settings_port } = create_harness(mode, {});

    await load_settings(service);

    expect(settings_port.set_setting).not.toHaveBeenCalled();
  });
});
