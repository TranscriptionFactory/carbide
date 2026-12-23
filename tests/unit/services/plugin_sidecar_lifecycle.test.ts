import { beforeEach, describe, expect, it, vi } from "vitest";
import { PluginService } from "$lib/features/plugin/application/plugin_service";
import { PluginSettingsService } from "$lib/features/plugin/application/plugin_settings_service";
import type { PluginRpcContext } from "$lib/features/plugin/application/plugin_rpc_handler";
import type {
  PluginHostPort,
  PluginManifest,
  PluginSettingsPort,
} from "$lib/features/plugin/ports";
import { PluginSettingsStore } from "$lib/features/plugin/state/plugin_settings_store.svelte";
import { PluginStore } from "$lib/features/plugin/state/plugin_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { create_test_vault } from "../helpers/test_fixtures";

const PLUGIN_ID = "wiki";
const SERVER_ID = `${PLUGIN_ID}:server`;

function make_manifest(id: string): PluginManifest {
  return {
    id,
    name: id,
    version: "1.0.0",
    author: "Test",
    description: "",
    api_version: "1",
    permissions: ["sidecar:access"],
  };
}

function create_harness() {
  const store = new PluginStore();
  const settings_store = new PluginSettingsStore();
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const host = {
    install_bundled: vi.fn().mockResolvedValue([]),
    discover: vi.fn().mockResolvedValue([]),
    load: vi.fn().mockResolvedValue(undefined),
    unload: vi.fn().mockResolvedValue(undefined),
    delete_plugin: vi.fn().mockResolvedValue(undefined),
    get_bundled_ids: vi.fn().mockResolvedValue([]),
    watch: vi.fn().mockResolvedValue(undefined),
    unwatch: vi.fn().mockResolvedValue(undefined),
    subscribe_plugin_changes: vi.fn().mockReturnValue(() => {}),
  } satisfies PluginHostPort;
  const settings_port: PluginSettingsPort = {
    read_settings: vi
      .fn()
      .mockResolvedValue({ schema_version: 1, plugins: {} }),
    write_settings: vi.fn().mockResolvedValue(undefined),
    approve_permission: vi.fn().mockResolvedValue(undefined),
    deny_permission: vi.fn().mockResolvedValue(undefined),
  };
  const sidecar = {
    start: vi.fn().mockResolvedValue(undefined),
    stop: vi.fn().mockResolvedValue(undefined),
    call_tool: vi.fn(),
    status: vi.fn(),
  };
  const service = new PluginService(store, vault_store, host);
  service.set_settings_service(
    new PluginSettingsService(settings_store, vault_store, settings_port),
    settings_store,
  );
  service.initialize_rpc({
    services: {},
    stores: {},
    sidecar,
  } as unknown as PluginRpcContext);

  function start_server(id: string) {
    return service.handle_rpc(id, {
      id: "start",
      method: "sidecar.start",
      params: ["server", "/bin/tool"],
    });
  }

  async function run_plugin_with_server(id: string) {
    const manifest = make_manifest(id);
    settings_store.set_entry(id, {
      enabled: true,
      version: manifest.version,
      source: "local",
      permissions_granted: ["sidecar:access"],
      permissions_pending: [],
      settings: {},
      content_hash: null,
    });
    store.plugins.set(id, {
      manifest,
      path: `/vault/.carbide/plugins/${id}`,
      enabled: true,
      status: "active",
    });
    const response = await start_server(id);
    expect(response.error).toBeUndefined();
  }

  return {
    store,
    host,
    sidecar,
    service,
    settings_port,
    start_server,
    run_plugin_with_server,
  };
}

describe("the sidecar of a plugin that goes away", () => {
  let harness: ReturnType<typeof create_harness>;

  beforeEach(async () => {
    harness = create_harness();
    await harness.run_plugin_with_server(PLUGIN_ID);
  });

  it.each<[string, (service: PluginService) => Promise<void> | void]>([
    ["is disabled", (service) => service.disable_plugin(PLUGIN_ID)],
    ["is uninstalled", (service) => service.uninstall_plugin(PLUGIN_ID)],
    ["is reloaded", (service) => service.reload_plugin(PLUGIN_ID)],
    ["is set to idle", (service) => service.unload_then_idle(PLUGIN_ID)],
    ["loses its vault", (service) => service.clear_active_vault()],
    [
      "crashes",
      (service) => {
        service.mark_plugin_crashed(PLUGIN_ID, "iframe died");
      },
    ],
  ])("stops when the plugin %s", async (_name, leave) => {
    await leave(harness.service);

    expect(harness.sidecar.stop.mock.calls).toEqual([[SERVER_ID]]);
  });

  it("leaves the server of another plugin running", async () => {
    await harness.run_plugin_with_server("other");

    await harness.service.disable_plugin(PLUGIN_ID);

    expect(harness.sidecar.stop.mock.calls).toEqual([[SERVER_ID]]);
  });

  it("stops when the host cannot unload the plugin", async () => {
    harness.host.unload.mockRejectedValueOnce(new Error("host is busy"));

    await harness.service.disable_plugin(PLUGIN_ID);

    expect(harness.sidecar.stop.mock.calls).toEqual([[SERVER_ID]]);
    expect(harness.store.plugins.get(PLUGIN_ID)?.status).toBe("error");
  });

  it("still disables the plugin when the stop fails", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    harness.sidecar.stop.mockRejectedValueOnce(
      new Error("MCP server not found: wiki:server"),
    );

    await harness.service.disable_plugin(PLUGIN_ID);

    expect(harness.store.plugins.get(PLUGIN_ID)).toMatchObject({
      enabled: false,
      status: "idle",
    });
    await vi.waitFor(() => {
      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining("MCP server not found: wiki:server"),
      );
    });
    warn.mockRestore();
  });

  // A stop can take seconds. A vault switch that waited for it would clear the
  // plugins of the next vault after they load.
  it("does not hold the unload until the server has stopped", async () => {
    harness.sidecar.stop.mockReturnValueOnce(new Promise(() => {}));

    await harness.service.clear_active_vault();

    expect(harness.store.plugins.size).toBe(0);
  });
});

describe("a plugin that starts its server again while it goes away", () => {
  let harness: ReturnType<typeof create_harness>;

  beforeEach(async () => {
    harness = create_harness();
    await harness.run_plugin_with_server(PLUGIN_ID);
    harness.sidecar.start.mockClear();
  });

  async function expect_refused() {
    const response = await harness.start_server(PLUGIN_ID);
    expect(response.error).toContain("not loaded");
    expect(harness.sidecar.start).not.toHaveBeenCalled();
  }

  it.each<[string, (service: PluginService) => Promise<void>]>([
    ["disable", (service) => service.disable_plugin(PLUGIN_ID)],
    ["uninstall", (service) => service.uninstall_plugin(PLUGIN_ID)],
    ["reload", (service) => service.reload_plugin(PLUGIN_ID)],
    ["unload to idle", (service) => service.unload_then_idle(PLUGIN_ID)],
  ])("is refused during the %s", async (_name, leave) => {
    let unloaded!: () => void;
    harness.host.unload.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        unloaded = resolve;
      }),
    );
    const left = leave(harness.service);

    await expect_refused();
    unloaded();
    await left;
  });

  it("is refused while the disabled state is saved", async () => {
    let saved!: () => void;
    vi.mocked(harness.settings_port.write_settings).mockReturnValueOnce(
      new Promise<void>((resolve) => {
        saved = resolve;
      }),
    );
    const disabled = harness.service.disable_plugin(PLUGIN_ID);
    await vi.waitFor(() => {
      expect(harness.settings_port.write_settings).toHaveBeenCalled();
    });

    await expect_refused();
    saved();
    await disabled;
  });

  it("is refused after a crash and after a failed unload", async () => {
    harness.service.mark_plugin_crashed(PLUGIN_ID, "iframe died");
    await expect_refused();

    harness.host.unload.mockRejectedValueOnce(new Error("host is busy"));
    await harness.service.disable_plugin(PLUGIN_ID);
    await expect_refused();
  });

  it.each<[string, (service: PluginService) => Promise<void>]>([
    ["it is reloaded", (service) => service.reload_plugin(PLUGIN_ID)],
    [
      "it is enabled again",
      async (service) => {
        await service.disable_plugin(PLUGIN_ID);
        await service.enable_plugin(PLUGIN_ID);
      },
    ],
    [
      "it is activated again",
      async (service) => {
        await service.unload_then_idle(PLUGIN_ID);
        await service.load_and_activate(PLUGIN_ID);
      },
    ],
  ])("can start its server after %s", async (_name, come_back) => {
    await come_back(harness.service);

    const response = await harness.start_server(PLUGIN_ID);

    expect(response.error).toBeUndefined();
    expect(harness.sidecar.start).toHaveBeenCalledTimes(1);
  });

  it("does not stop another plugin from a start", async () => {
    await harness.service.disable_plugin(PLUGIN_ID);

    await harness.run_plugin_with_server("other");

    expect(harness.sidecar.start).toHaveBeenCalledTimes(1);
  });
});
