import { beforeEach, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { McpService, McpStore, register_mcp_actions } from "$lib/features/mcp";
import { toast } from "$lib/shared/ui/toast";

vi.mock("$lib/shared/ui/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

beforeEach(() => {
  vi.clearAllMocks();
});

function setup(start_error: string | null = null) {
  const registry = new ActionRegistry();
  const ui = new UIStore();
  const mcp_store = new McpStore();
  const copy_text = vi.fn(() => Promise.resolve());
  const read_token = vi.fn(() => Promise.resolve("token-1"));
  const status = start_error
    ? { status: "failed", transport: null, error: start_error }
    : { status: "running", transport: "http:4000" };
  const port = {
    start: vi.fn(() => Promise.resolve(status)),
    get_status: vi.fn(() =>
      Promise.resolve({ status: "stopped", transport: null }),
    ),
    get_setup_status: vi.fn(() => Promise.resolve({ httpPort: 4000 })),
    read_token,
  };
  register_mcp_actions({
    registry,
    stores: { ui } as never,
    services: { clipboard: { copy_text } } as never,
    mcp_service: new McpService(port as never, mcp_store),
    mcp_store,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });
  const open_settings = vi.fn();
  registry.register({
    id: ACTION_IDS.settings_open,
    label: "Open Settings",
    execute: open_settings,
  });
  return { registry, ui, mcp_store, copy_text, read_token, open_settings };
}

it("opens with a fresh server status and reads no token", async () => {
  const s = setup();
  await s.registry.execute(ACTION_IDS.mcp_open_connect);
  expect(s.ui.mcp_connect_dialog.open).toBe(true);
  expect(s.mcp_store.setup_status?.httpPort).toBe(4000);
  expect(s.read_token).not.toHaveBeenCalled();
  expect(s.copy_text).not.toHaveBeenCalled();
});

it("copies the current token after a command replaced the clipboard", async () => {
  const s = setup();
  await s.registry.execute(ACTION_IDS.mcp_open_connect);
  await s.registry.execute(ACTION_IDS.mcp_copy_connect_token);
  await s.registry.execute(ACTION_IDS.mcp_copy_connect_command, "codex");
  s.read_token.mockResolvedValue("token-2");
  await s.registry.execute(ACTION_IDS.mcp_copy_connect_token);
  expect(s.copy_text.mock.calls).toEqual([["token-1"], ["codex"], ["token-2"]]);
});

it("shows an error when the token cannot be read", async () => {
  const s = setup();
  await s.registry.execute(ACTION_IDS.mcp_open_connect);
  s.read_token.mockRejectedValue(new Error("denied"));
  await s.registry.execute(ACTION_IDS.mcp_copy_connect_token);
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith(
    "Couldn't copy the MCP token",
    expect.anything(),
  );
});

it("gives no token while the dialog is closed", async () => {
  const s = setup();
  await s.registry.execute(ACTION_IDS.mcp_open_connect);
  await s.registry.execute(ACTION_IDS.mcp_close_connect);
  await s.registry.execute(ACTION_IDS.mcp_copy_connect_token);
  expect(s.ui.mcp_connect_dialog.open).toBe(false);
  expect(s.copy_text).not.toHaveBeenCalled();
});

it.each([
  [null, true, 0],
  ["could not use port 3457", false, 1],
])("starts the server (error: %s)", async (error, running, toasts) => {
  const s = setup(error);
  await s.registry.execute(ACTION_IDS.mcp_open_connect);
  await s.registry.execute(ACTION_IDS.mcp_start_connect_server);
  expect(s.mcp_store.is_running).toBe(running);
  expect(toast.error).toHaveBeenCalledTimes(toasts);
});

it("closes and opens the MCP setting", async () => {
  const s = setup();
  await s.registry.execute(ACTION_IDS.mcp_open_connect);
  await s.registry.execute(ACTION_IDS.mcp_open_connect_setting);
  expect(s.ui.mcp_connect_dialog.open).toBe(false);
  expect(s.open_settings).toHaveBeenCalledExactlyOnceWith("mcp_server");
});

it("closes when the vault state resets", async () => {
  const s = setup();
  await s.registry.execute(ACTION_IDS.mcp_open_connect);
  s.ui.reset_for_new_vault();
  expect(s.ui.mcp_connect_dialog.open).toBe(false);
});
