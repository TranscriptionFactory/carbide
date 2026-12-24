import { describe, expect, it, vi, beforeEach } from "vitest";

vi.mock("@tauri-apps/api/event", () => ({ listen: vi.fn() }));
vi.mock("$lib/shared/utils/detect_platform", () => ({ is_tauri: true }));
// The bridge posts its answer back over the wire; without this the failure path
// logs through the Tauri logger, which has no window under the node env.
vi.mock("$lib/shared/adapters/tauri_invoke", () => ({
  tauri_invoke: vi.fn().mockResolvedValue(undefined),
}));

import { listen } from "@tauri-apps/api/event";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";
import { create_assistant_chat_mcp_bridge_reactor } from "$lib/reactors/assistant_chat_mcp_bridge.reactor.svelte";
import { resolve_assistant_provider } from "$lib/features/assistant";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";

const mock_listen = vi.mocked(listen);

const missing_cli: AiProviderConfig = {
  id: "codex",
  name: "Codex",
  transport: { kind: "cli", command: "codex", args: ["exec"] },
};

const present_cli: AiProviderConfig = {
  id: "claude",
  name: "Claude Code",
  transport: { kind: "cli", command: "claude", args: ["-p"] },
};

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function make_kernel(providers: AiProviderConfig[]) {
  return {
    resolve_provider: vi.fn(async (requested_id?: string) => {
      const resolution = await resolve_assistant_provider({
        providers,
        requested_id: requested_id ?? "auto",
        detect_status: (config) =>
          Promise.resolve(config.id === "codex" ? "missing" : "present"),
      });
      return resolution.status === "resolved" ? resolution.provider : null;
    }),
  };
}

function setup(providers: AiProviderConfig[]) {
  const handlers = new Map<string, (event: { payload: unknown }) => void>();
  const unlisten = vi.fn();
  mock_listen.mockImplementation((name, fn) => {
    handlers.set(name, fn as (event: { payload: unknown }) => void);
    return Promise.resolve(unlisten);
  });

  const chat_service = {
    query: vi.fn(() =>
      (async function* () {
        yield { type: "done" as const };
      })(),
    ),
  };
  const ui_store = new UIStore();
  ui_store.editor_settings.ai_providers = providers;
  ui_store.editor_settings.ai_default_provider_id = "auto";
  ui_store.editor_settings.ai_enabled = true;
  const assistant_kernel = make_kernel(providers);

  const cleanup = create_assistant_chat_mcp_bridge_reactor(
    chat_service as never,
    ui_store,
    assistant_kernel as never,
  );

  return {
    emit: (payload: unknown) => handlers.get("rag://mcp-query")?.({ payload }),
    cancel: (id: number) =>
      handlers.get("rag://mcp-query-cancel")?.({ payload: id }),
    unlisten,
    assistant_kernel,
    chat_service,
    ui_store,
    cleanup,
  };
}

const query_event = {
  id: 1,
  question: "what is it?",
  folder: null,
  tag: null,
};

describe("rag mcp bridge reactor", () => {
  beforeEach(() => {
    mock_listen.mockReset();
  });

  // I3: the reactor used to hold a verbatim copy of the `providers[0]` rule and
  // would answer an MCP query with a provider whose CLI was not installed.
  it("resolves the provider through the kernel, skipping an unavailable one", async () => {
    const { emit, assistant_kernel, chat_service, cleanup } = setup([
      missing_cli,
      present_cli,
    ]);
    await flush();

    emit(query_event);
    await flush();

    expect(assistant_kernel.resolve_provider).toHaveBeenCalledWith("auto");
    expect(chat_service.query).toHaveBeenCalledWith(
      expect.objectContaining({
        provider_config: expect.objectContaining({ id: "claude" }),
      }),
    );
    cleanup();
  });

  it("answers with no provider rather than an unavailable one", async () => {
    const { emit, chat_service, cleanup } = setup([missing_cli]);
    await flush();

    emit(query_event);
    await flush();

    expect(chat_service.query).not.toHaveBeenCalled();
    cleanup();
  });

  // The settings reach the bridge per event, not once at wiring time, so
  // toggling the kill switch takes effect on the next query rather than the
  // next restart.
  it("reads the settings at event time, so the kill switch applies immediately", async () => {
    const { emit, chat_service, ui_store, cleanup } = setup([present_cli]);
    await flush();

    ui_store.editor_settings.ai_enabled = false;
    emit(query_event);
    await flush();

    expect(chat_service.query).not.toHaveBeenCalled();
    cleanup();
  });

  it("ignores events after cleanup", async () => {
    const { emit, assistant_kernel, cleanup } = setup([present_cli]);
    await flush();

    cleanup();
    emit(query_event);
    await flush();

    expect(assistant_kernel.resolve_provider).not.toHaveBeenCalled();
  });

  it("removes both listeners on cleanup", async () => {
    const { unlisten, cleanup } = setup([present_cli]);
    await flush();

    cleanup();

    expect(unlisten).toHaveBeenCalledTimes(2);
  });

  describe("a cancel from the server", () => {
    type StartedRun = { on_run_started?: (handle: unknown) => void };

    function setup_open_runs(retrieval: Promise<unknown> = Promise.resolve()) {
      const bridge = setup([present_cli]);
      const stops: ReturnType<typeof vi.fn>[] = [];
      bridge.chat_service.query.mockImplementation(((input: StartedRun) =>
        (async function* () {
          await retrieval;
          let finish = () => {};
          const stopped = new Promise<void>((resolve) => (finish = resolve));
          const stop = vi.fn(finish);
          stops.push(stop);
          input.on_run_started?.({ id: "run", stop });
          await stopped;
          yield* [];
        })()) as never);
      return { ...bridge, stops };
    }

    beforeEach(() => {
      vi.mocked(tauri_invoke).mockClear();
    });

    it("stops the run of that query only and sends no answer", async () => {
      const { emit, cancel, stops, cleanup } = setup_open_runs();
      await flush();
      emit(query_event);
      emit({ ...query_event, id: 2 });
      await flush();
      await flush();
      expect(stops).toHaveLength(2);

      cancel(1);
      await flush();

      expect(stops[0]).toHaveBeenCalledOnce();
      expect(stops[1]).not.toHaveBeenCalled();
      expect(tauri_invoke).not.toHaveBeenCalled();
      cleanup();
    });

    it("stops a run that starts after the cancel", async () => {
      let end_retrieval = () => {};
      const retrieval = new Promise<void>((resolve) => {
        end_retrieval = resolve;
      });
      const { emit, cancel, chat_service, stops, cleanup } =
        setup_open_runs(retrieval);
      await flush();
      emit(query_event);
      await flush();
      expect(chat_service.query).toHaveBeenCalledOnce();
      expect(stops).toHaveLength(0);

      cancel(1);
      end_retrieval();
      await flush();

      expect(stops[0]).toHaveBeenCalledOnce();
      cleanup();
    });

    it("starts no query when it comes before the provider is known", async () => {
      const { emit, cancel, chat_service, cleanup } = setup([present_cli]);
      await flush();
      emit(query_event);
      cancel(1);
      await flush();

      expect(chat_service.query).not.toHaveBeenCalled();
      cleanup();
    });

    it("ignores the id of a query that has its answer", async () => {
      const { emit, cancel, cleanup } = setup([present_cli]);
      await flush();
      emit(query_event);
      await flush();
      expect(tauri_invoke).toHaveBeenCalledOnce();

      expect(() => cancel(1)).not.toThrow();
      cleanup();
    });
  });
});
