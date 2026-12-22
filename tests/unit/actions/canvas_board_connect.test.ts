import { beforeEach, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { register_canvas_actions } from "$lib/features/canvas/application/canvas_actions";
import { McpStore } from "$lib/features/mcp";
import { toast } from "$lib/shared/ui/toast";

vi.mock("$lib/shared/ui/toast", () => ({
  toast: { error: vi.fn(), success: vi.fn() },
}));

beforeEach(() => {
  vi.mocked(toast.error).mockClear();
});

function setup(
  options: { issue?: () => Promise<string>; server_starts?: boolean } = {},
) {
  const registry = new ActionRegistry();
  const ui = new UIStore();
  const mcp_store = new McpStore();
  const copy_text = vi.fn(() => Promise.resolve());
  const mcp_service = {
    refresh_status: vi.fn(() => Promise.resolve()),
    refresh_setup_status: vi.fn(() => {
      mcp_store.set_setup_status({
        claudeDesktopConfigured: false,
        claudeCodeConfigured: false,
        httpPort: 4000,
        tokenExists: true,
        cliInstalled: false,
        cliPath: null,
      });
      return Promise.resolve();
    }),
    start: vi.fn(() => {
      if (options.server_starts)
        mcp_store.set_status({ status: "running", transport: "http" });
      return Promise.resolve();
    }),
  };
  register_canvas_actions({
    registry,
    stores: { ui, tab: { active_tab_id: "tab" } } as never,
    canvas_service: {
      issue_board: options.issue ?? (() => Promise.resolve("secret")),
    } as never,
    services: { clipboard: { copy_text } } as never,
    document_store: {
      get_viewer_state: () => null,
      get_content_state: () => null,
    } as never,
    mcp_service: mcp_service as never,
    mcp_store,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });
  return { registry, ui, mcp_store, mcp_service, copy_text };
}

it("opens the connection steps with fresh server status and copies the credential", async () => {
  const s = setup();
  await s.registry.execute(ACTION_IDS.canvas_issue_board, "tab");
  expect(s.ui.board_connect_dialog).toEqual({
    open: true,
    credential: "secret",
  });
  expect(s.mcp_service.refresh_status).toHaveBeenCalledOnce();
  expect(s.mcp_store.setup_status?.httpPort).toBe(4000);
  expect(s.copy_text).toHaveBeenCalledWith("secret");
});

it("re-copies the credential after a command replaced the clipboard, and forgets it on close", async () => {
  const s = setup();
  await s.registry.execute(ACTION_IDS.canvas_issue_board, "tab");
  await s.registry.execute(ACTION_IDS.canvas_copy_board_command, "codex");
  await s.registry.execute(ACTION_IDS.canvas_copy_board_credential);
  expect(s.copy_text.mock.calls).toEqual([["secret"], ["codex"], ["secret"]]);
  await s.registry.execute(ACTION_IDS.canvas_close_board_connect);
  expect(s.ui.board_connect_dialog).toEqual({ open: false, credential: "" });
  await s.registry.execute(ACTION_IDS.canvas_copy_board_credential);
  expect(s.copy_text).toHaveBeenCalledTimes(3);
});

it("keeps the steps closed when sharing fails", async () => {
  const s = setup({ issue: () => Promise.reject(new Error("denied")) });
  await s.registry.execute(ACTION_IDS.canvas_issue_board, "tab");
  expect(s.ui.board_connect_dialog.open).toBe(false);
  expect(s.copy_text).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith(
    "Couldn't share the board",
    expect.anything(),
  );
});

it.each([
  [true, 0],
  [false, 1],
])(
  "starts the MCP server from the steps (starts: %s)",
  async (starts, errors) => {
    const s = setup({ server_starts: starts });
    s.ui.board_connect_dialog = { open: true, credential: "secret" };
    await s.registry.execute(ACTION_IDS.canvas_start_board_server);
    expect(s.mcp_service.start).toHaveBeenCalledOnce();
    expect(s.mcp_store.is_running).toBe(starts);
    expect(toast.error).toHaveBeenCalledTimes(errors);
  },
);

it("shows why the server could not start", async () => {
  const s = setup();
  await s.registry.execute(ACTION_IDS.canvas_issue_board, "tab");
  s.mcp_service.start.mockImplementation(() => {
    s.mcp_store.set_status({
      status: "failed",
      transport: null,
      error: "could not use port 3457",
    });
    return Promise.resolve();
  });

  await s.registry.execute(ACTION_IDS.canvas_start_board_server);

  const [title, options] = vi.mocked(toast.error).mock.calls[0] ?? [];
  expect(title).toBe("Couldn't start the MCP server");
  expect(options?.description).toContain("could not use port 3457");
});
