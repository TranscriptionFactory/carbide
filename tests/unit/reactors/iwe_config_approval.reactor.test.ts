/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { MarkdownLspService } from "$lib/features/markdown_lsp/application/markdown_lsp_service";
import { MarkdownLspStore } from "$lib/features/markdown_lsp/state/markdown_lsp_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { create_markdown_lsp_lifecycle_reactor } from "$lib/reactors/markdown_lsp_lifecycle.reactor.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import type { MarkdownLspPort } from "$lib/features/markdown_lsp/ports";
import type { MarkdownLspStatusEvent } from "$lib/features/markdown_lsp/types";
import type { EditorStore } from "$lib/features/editor";
import type { ActionRegistry } from "$lib/app";
import type { VaultId, VaultPath } from "$lib/shared/types/ids";
import { create_test_ports } from "../../adapters/test_ports";
import { OpenNote } from "../helpers/open_note_state.svelte";
import { create_test_vault } from "../helpers/test_fixtures";
import { make_provider } from "../helpers/assistant_fixtures";

const NOT_APPROVED = "markdown_lsp:iwe_config_not_approved";
const REVIEW = {
  config_path: "/vault/.iwe/config.toml",
  content: "[commands.x]",
  content_hash: "hash-1",
  unknown_commands: ["[commands.x]"],
};
const CLI_A = make_provider({ id: "cli-a", name: "CLI A" });
const CLI_B = make_provider({ id: "cli-b", name: "CLI B" });

function setup(
  start: ReturnType<typeof vi.fn>,
  review: ReturnType<typeof vi.fn> = vi.fn().mockResolvedValue(REVIEW),
) {
  let emit_status: ((event: MarkdownLspStatusEvent) => void) | null = null;
  const approve = vi.fn().mockResolvedValue(undefined);
  const port = {
    ...create_test_ports().markdown_lsp,
    start,
    stop: vi.fn().mockResolvedValue(undefined),
    iwe_config_review: review,
    iwe_config_approve: approve,
    subscribe_status: (callback: typeof emit_status) => {
      emit_status = callback;
      return () => {};
    },
  } as unknown as MarkdownLspPort;

  const vault_store = new VaultStore();
  const vault = create_test_vault();
  vault_store.set_vault(vault);
  const ui_store = new UIStore();
  const settings = {
    ...DEFAULT_EDITOR_SETTINGS,
    markdown_lsp_enabled: true,
    markdown_lsp_provider: "iwes" as const,
    ai_enabled: true,
    ai_providers: [CLI_A, CLI_B],
    iwe_ai_provider_id: "cli-a",
  };
  ui_store.set_editor_settings(settings);
  ui_store.editor_settings_loaded = true;
  const editor = new OpenNote();
  const store = new MarkdownLspStore();
  const service = new MarkdownLspService(port, store, vault_store);
  const execute = vi.fn().mockResolvedValue(undefined);
  const cleanup = create_markdown_lsp_lifecycle_reactor(
    vault_store,
    editor as unknown as EditorStore,
    service,
    ui_store,
    store,
    { execute } as unknown as ActionRegistry,
  );
  flushSync();
  const open_vault = (next: typeof vault, note: string | null) => {
    vault_store.set_vault(next);
    editor.open_note = note ? { meta: { path: note } } : null;
    flushSync();
  };
  return {
    open_vault,
    start,
    approve,
    store,
    service,
    vault,
    vault_store,
    ui_store,
    settings,
    execute,
    cleanup,
    emit_status: (event: MarkdownLspStatusEvent) => emit_status?.(event),
  };
}

async function advance(ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  flushSync();
}

const RUNNING = {
  completion_trigger_characters: [],
  effective_provider: "iwes",
  server_capabilities: {},
};

let context: ReturnType<typeof setup>;

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  context.cleanup();
  vi.useRealTimers();
});

describe("IWE config that the user did not approve", () => {
  it("asks one time and does not start again by itself", async () => {
    context = setup(vi.fn().mockRejectedValue(new Error(NOT_APPROVED)));
    await advance(0);
    expect(context.store.iwe_config_review).toEqual(REVIEW);

    context.service.decline_iwe_config();
    await advance(120_000);

    expect(context.start).toHaveBeenCalledTimes(1);
    expect(context.store.iwe_config_review).toBeNull();
    expect(JSON.stringify(context.store.status)).toContain(
      "Carbide did not write",
    );
  });

  it("asks again when the user restarts the server after Cancel", async () => {
    context = setup(vi.fn().mockRejectedValue(new Error(NOT_APPROVED)));
    await advance(0);
    context.service.decline_iwe_config();

    await context.service.restart();

    expect(context.store.iwe_config_review).toEqual(REVIEW);
  });

  it("starts the server after the approval of the exact content", async () => {
    context = setup(
      vi
        .fn()
        .mockRejectedValueOnce(new Error(NOT_APPROVED))
        .mockResolvedValue(RUNNING),
    );
    await advance(0);

    await context.service.approve_iwe_config();
    await advance(60_000);

    expect(context.approve).toHaveBeenCalledExactlyOnceWith(
      context.vault.id,
      "hash-1",
    );
    expect(context.start).toHaveBeenCalledTimes(2);
    expect(context.store.status).toBe("running");
    expect(context.store.iwe_config_review).toBeNull();
  });

  it("asks when a changed config stops a start after a crash", async () => {
    context = setup(vi.fn().mockResolvedValue(RUNNING));
    await advance(0);

    context.emit_status({
      type: "status_changed",
      vault_id: context.vault.id,
      status: { failed: { message: `LSP start refused: ${NOT_APPROVED}` } },
    });
    await advance(60_000);

    expect(context.store.iwe_config_review).toEqual(REVIEW);
    expect(context.start).toHaveBeenCalledTimes(1);
  });

  it("closes the question when the server is switched off", async () => {
    context = setup(vi.fn().mockRejectedValue(new Error(NOT_APPROVED)));
    await advance(0);

    context.ui_store.set_editor_settings({
      ...context.settings,
      markdown_lsp_enabled: false,
    });
    flushSync();
    await advance(0);

    expect(context.store.iwe_config_review).toBeNull();
    expect(context.store.status).toBe("stopped");
  });

  it("asks nothing after a different failure", async () => {
    context = setup(vi.fn().mockRejectedValue(new Error("no binary")));
    await advance(0);

    expect(context.store.iwe_config_review).toBeNull();
    expect(context.store.awaiting_iwe_approval).toBe(false);
    expect(context.store.status).toEqual({ failed: { message: "no binary" } });
  });
});

describe("IWE question after a change of the vault", () => {
  const vault_b = create_test_vault({
    id: "vault-b" as VaultId,
    path: "/vault-b" as VaultPath,
  });
  const refuse = () => vi.fn().mockRejectedValue(new Error(NOT_APPROVED));

  it("closes the question and its message in the next vault", async () => {
    context = setup(refuse());
    await advance(0);
    expect(context.store.iwe_config_review).toEqual(REVIEW);

    context.open_vault(vault_b, null);
    await advance(0);

    expect(context.store.iwe_config_review).toBeNull();
    expect(context.store.status).toBe("stopped");
  });

  it("does not show a question whose review comes after the change", async () => {
    let show: (value: typeof REVIEW) => void = () => {};
    const review = vi.fn().mockReturnValue(
      new Promise((resolve) => {
        show = resolve;
      }),
    );
    context = setup(refuse(), review);
    await advance(0);
    expect(review).toHaveBeenCalledTimes(1);

    context.open_vault(vault_b, null);
    show(REVIEW);
    await advance(0);

    expect(context.store.iwe_config_review).toBeNull();
    expect(context.store.status).toBe("stopped");
  });

  it("does not show a question whose start fails after the change", async () => {
    let fail: (error: Error) => void = () => {};
    context = setup(
      vi.fn().mockReturnValue(
        new Promise((_, reject) => {
          fail = reject;
        }),
      ),
    );
    await advance(0);

    context.open_vault(vault_b, null);
    fail(new Error(NOT_APPROVED));
    await advance(0);

    expect(context.store.iwe_config_review).toBeNull();
    expect(context.store.status).toBe("stopped");
  });

  it("saves nothing and starts nothing for an answer that comes late", async () => {
    context = setup(refuse());
    await advance(0);

    context.vault_store.set_vault(vault_b);
    await context.service.approve_iwe_config();

    expect(context.approve).not.toHaveBeenCalled();
    expect(context.start).toHaveBeenCalledTimes(1);
    expect(context.store.iwe_config_review).toBeNull();
  });

  it("asks again when the user returns to the first vault", async () => {
    context = setup(refuse());
    await advance(0);
    context.open_vault(vault_b, null);
    await advance(0);

    context.open_vault(context.vault, "a.md");
    await advance(60_000);

    expect(context.start).toHaveBeenCalledTimes(2);
    expect(context.store.iwe_config_review).toEqual(REVIEW);
  });
});

describe("IWE transform provider", () => {
  it.each(["the approval", "Restart after Cancel and the approval"])(
    "sends the provider with the start after %s",
    async (path) => {
      context = setup(vi.fn().mockRejectedValue(new Error(NOT_APPROVED)));
      await advance(0);
      if (path !== "the approval") {
        context.service.decline_iwe_config();
        await context.service.restart();
      }
      context.start.mockResolvedValue(RUNNING);

      await context.service.approve_iwe_config();

      expect(context.start.mock.calls.at(-1)?.[4]).toMatchObject({
        id: "cli-a",
      });
      expect(context.store.status).toBe("running");
    },
  );

  it("sends the new provider with the restart after a rewrite", async () => {
    context = setup(vi.fn().mockResolvedValue(RUNNING));
    await advance(0);

    await context.service.rewrite_provider_and_restart(CLI_B);

    expect(context.start.mock.calls.at(-1)?.[4]).toMatchObject({ id: "cli-b" });
  });

  it("starts the server with an API provider", async () => {
    context = setup(vi.fn().mockResolvedValue(RUNNING));
    const api = make_provider({
      id: "api",
      name: "API",
      transport: { kind: "api", base_url: "http://localhost:1/v1" },
    });
    context.ui_store.set_editor_settings({
      ...context.settings,
      ai_providers: [api],
      ai_default_provider_id: "api",
      iwe_ai_provider_id: "auto",
    });
    flushSync();
    await advance(0);

    const last = context.start.mock.calls.at(-1);
    expect(last?.[4]).toMatchObject({ id: "api" });
    expect(context.store.status).toBe("running");
  });

  it("applies a new provider without a restart of the app", async () => {
    context = setup(vi.fn().mockResolvedValue(RUNNING));
    await advance(0);

    context.ui_store.set_editor_settings({
      ...context.settings,
      iwe_ai_provider_id: "cli-b",
    });
    flushSync();
    await advance(0);

    expect(context.start).toHaveBeenCalledTimes(2);
    const last = context.start.mock.calls.at(-1);
    expect(last?.[4]).toMatchObject({ id: "cli-b" });
  });

  it("reads the transforms again after the server started", async () => {
    let finish: (value: typeof RUNNING) => void = () => {};
    context = setup(
      vi.fn().mockReturnValue(
        new Promise((resolve) => {
          finish = resolve;
        }),
      ),
    );
    await advance(1_000);
    context.execute.mockClear();

    finish(RUNNING);
    await advance(1_000);

    expect(context.execute).toHaveBeenCalledWith("iwe.refresh_transforms");
  });
});
