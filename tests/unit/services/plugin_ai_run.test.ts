import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiService, create_plugin_ai_host } from "$lib/features/ai";
import {
  AssistantKernelService,
  AssistantRunStore,
  type AssistantTransportPort,
  type RunEvent,
} from "$lib/features/assistant";
import { PluginService } from "$lib/features/plugin/application/plugin_service";
import { PluginSettingsService } from "$lib/features/plugin/application/plugin_settings_service";
import type { PluginRpcContext } from "$lib/features/plugin/application/plugin_rpc_handler";
import type {
  PluginHostPort,
  PluginSettingsPort,
} from "$lib/features/plugin/ports";
import { PluginSettingsStore } from "$lib/features/plugin/state/plugin_settings_store.svelte";
import { PluginStore } from "$lib/features/plugin/state/plugin_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import { create_mock_probe_port } from "../helpers/assistant_fixtures";
import { create_test_vault } from "../helpers/test_fixtures";

const PLUGIN_ID = "summarizer";

const provider: AiProviderConfig = {
  id: "lmstudio",
  name: "LM Studio",
  transport: { kind: "api", base_url: "http://localhost:1234/v1" },
};

function create_slow_transport() {
  const signals: AbortSignal[] = [];
  let answer!: (events: RunEvent[]) => void;
  const answered = new Promise<RunEvent[]>((resolve) => (answer = resolve));
  const transport: AssistantTransportPort = {
    async *stream({ signal }) {
      if (signal) signals.push(signal);
      const stopped = new Promise<RunEvent[]>((resolve) => {
        signal?.addEventListener("abort", () => {
          resolve([]);
        });
      });
      yield* await Promise.race([answered, stopped]);
    },
  };
  return { transport, signals, answer };
}

function create_harness() {
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const runs = new AssistantRunStore();
  const { transport, signals, answer } = create_slow_transport();
  const kernel = new AssistantKernelService({
    transport,
    probe: create_mock_probe_port(),
    run_store: runs,
    vault_path: () => "/vault",
    providers: () => [provider],
    default_provider_id: () => provider.id,
    execution_timeout_seconds: () => 300,
  });
  const ai_service = new AiService({} as never, vault_store, kernel);
  const resolve_provider = vi.fn((id: string) => kernel.resolve_provider(id));

  const store = new PluginStore();
  const settings_store = new PluginSettingsStore();
  const service = new PluginService(store, vault_store, {
    install_bundled: vi.fn().mockResolvedValue([]),
    discover: vi.fn().mockResolvedValue([]),
    load: vi.fn().mockResolvedValue(undefined),
    unload: vi.fn().mockResolvedValue(undefined),
    delete_plugin: vi.fn().mockResolvedValue(undefined),
    get_bundled_ids: vi.fn().mockResolvedValue([]),
    watch: vi.fn().mockResolvedValue(undefined),
    unwatch: vi.fn().mockResolvedValue(undefined),
    subscribe_plugin_changes: vi.fn().mockReturnValue(() => {}),
  } satisfies PluginHostPort);
  service.set_settings_service(
    new PluginSettingsService(settings_store, vault_store, {
      read_settings: vi
        .fn()
        .mockResolvedValue({ schema_version: 1, plugins: {} }),
      write_settings: vi.fn().mockResolvedValue(undefined),
      approve_permission: vi.fn().mockResolvedValue(undefined),
      deny_permission: vi.fn().mockResolvedValue(undefined),
    } satisfies PluginSettingsPort),
    settings_store,
  );
  service.initialize_rpc({
    services: {},
    stores: {},
    ai: create_plugin_ai_host({
      ai_enabled: () => true,
      default_provider_id: () => provider.id,
      execution_timeout_seconds: () => 300,
      resolve_provider,
      vault_path: () => "/vault",
      open_note: () => ({
        path: as_note_path("notes/a.md"),
        title: "A",
        markdown: as_markdown_text("body"),
      }),
      execute: (input) => ai_service.execute_streaming(input),
    }),
  } as unknown as PluginRpcContext);

  function add_plugin(id: string, name: string) {
    settings_store.set_entry(id, {
      enabled: true,
      version: "1.0.0",
      source: "local",
      permissions_granted: ["ai:execute"],
      permissions_pending: [],
      settings: {},
      content_hash: null,
    });
    store.plugins.set(id, {
      manifest: {
        id,
        name,
        version: "1.0.0",
        author: "Test",
        description: "",
        api_version: "1",
        permissions: ["ai:execute"],
      },
      path: `/vault/.carbide/plugins/${id}`,
      enabled: true,
      status: "active",
    });
  }
  add_plugin(PLUGIN_ID, "Summarizer");

  const ask = (id = PLUGIN_ID) =>
    service.handle_rpc(id, {
      id: "ask",
      method: "ai.execute",
      params: [{ prompt: "Summarize" }],
    });

  return {
    service,
    runs,
    kernel,
    signals,
    answer,
    resolve_provider,
    add_plugin,
    ask,
  };
}

describe("an AI call of a plugin", () => {
  let harness: ReturnType<typeof create_harness>;

  beforeEach(() => {
    vi.useFakeTimers();
    harness = create_harness();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  async function ask_and_wait_for_run() {
    const response = harness.ask();
    await vi.advanceTimersByTimeAsync(0);
    const [run] = harness.runs.all;
    if (!run) throw new Error("the call started no run");
    return { response, run };
  }

  const STOPPED = {
    success: false,
    output: "",
    error: "The AI run was stopped.",
  };

  it("shows in the run list under the name of the plugin", async () => {
    const { run } = await ask_and_wait_for_run();

    expect(run).toMatchObject({
      kind: "background",
      label: "Summarizer",
      origin: { note_path: "notes/a.md" },
    });
  });

  it("tells the plugin that the user stopped the run", async () => {
    const { response, run } = await ask_and_wait_for_run();

    harness.kernel.stop(run.id);

    expect((await response).result).toEqual(STOPPED);
  });

  it("returns an answer that takes minutes", async () => {
    const { response } = await ask_and_wait_for_run();

    await vi.advanceTimersByTimeAsync(4 * 60_000);
    harness.answer([{ type: "text", text: "Short" }, { type: "done" }]);

    expect(await response).toEqual({
      id: "ask",
      result: { success: true, output: "Short", error: null },
    });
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
    const { response } = await ask_and_wait_for_run();

    await leave(harness.service);

    expect(harness.signals.map((signal) => signal.aborted)).toEqual([true]);
    expect((await response).result).toEqual(STOPPED);
  });

  it("starts no run when the plugin goes away before the provider is known", async () => {
    let resolve!: (config: AiProviderConfig) => void;
    harness.resolve_provider.mockReturnValueOnce(
      new Promise((done) => (resolve = done)),
    );
    const response = harness.ask();
    await vi.advanceTimersByTimeAsync(0);

    await harness.service.disable_plugin(PLUGIN_ID);
    resolve(provider);

    expect((await response).result).toEqual(STOPPED);
    expect(harness.runs.all).toEqual([]);
  });

  it("is refused after the unload of the plugin starts, until the next load", async () => {
    await harness.service.unload_plugin(PLUGIN_ID);

    expect((await harness.ask()).error).toBe(
      "ai.execute is refused: summarizer is not loaded",
    );
    expect(harness.runs.all).toEqual([]);

    await harness.service.load_plugin(PLUGIN_ID);
    const { run } = await ask_and_wait_for_run();
    expect(run.label).toBe("Summarizer");
  });

  it("continues when a different plugin goes away", async () => {
    harness.add_plugin("other", "Other");
    await ask_and_wait_for_run();

    await harness.service.disable_plugin("other");

    expect(harness.signals.map((signal) => signal.aborted)).toEqual([false]);
  });
});
