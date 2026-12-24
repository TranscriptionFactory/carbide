/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
import AppShellDialogs from "$lib/app/bootstrap/ui/app_shell_dialogs.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { agent_connect_steps } from "$lib/features/mcp/domain/agent_connect_steps";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { flushSync } from "../helpers/svelte_client_runtime";

let cleanup = () => {};

beforeEach(stub_match_media);

afterEach(async () => {
  cleanup();
  // bits-ui releases its scroll lock on a timer that needs the document.
  await new Promise((resolve) => setTimeout(resolve, 50));
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function render(
  options: {
    enabled?: boolean;
    running?: boolean;
    configured?: boolean;
    vault?: boolean;
  } = {},
) {
  const { enabled = true, running = true, configured = false } = options;
  const stores = create_app_stores();
  const vault = create_test_vault();
  if (options.vault !== false) stores.vault.set_vault(vault);
  stores.ui.set_editor_settings({
    ...stores.ui.editor_settings,
    mcp_enabled: enabled,
  });
  stores.mcp.set_status({
    status: running ? "running" : "stopped",
    transport: null,
  });
  stores.mcp.set_setup_status({
    claudeDesktopConfigured: false,
    claudeCodeConfigured: configured,
    httpPort: 4000,
    tokenExists: true,
    cliInstalled: false,
    cliPath: null,
  });
  const execute = vi.fn(() => Promise.resolve());
  const view = render_with_app_context(AppShellDialogs, {
    app_context: {
      stores,
      services: {},
      action_registry: { execute },
    } as never,
    props: { hide_choose_vault_button: false } as never,
  });
  cleanup = () => {
    view.cleanup();
  };
  flushSync(() => {
    stores.ui.mcp_connect_dialog = { open: true };
  });
  return { execute, vault };
}

function click(label: string) {
  const button = [...document.querySelectorAll("button")].find(
    (element) =>
      element.getAttribute("aria-label") === label ||
      element.textContent.trim() === label,
  );
  if (!button) throw new Error(`no button labelled ${label}`);
  button.click();
  flushSync();
}

function commands() {
  return [...document.querySelectorAll("pre")].map((el) => el.textContent);
}

function text() {
  return document.body.textContent.replace(/\s+/g, " ");
}

it("gives a Codex user the steps, and says what the token opens before it", () => {
  const { execute } = render();
  const steps = agent_connect_steps("vault", 4000, "local", "codex");

  expect(commands()).toEqual([steps.add_server, steps.start_session]);
  const warning = text().indexOf("every vault and every tool");
  expect(warning).toBeGreaterThan(-1);
  expect(warning).toBeLessThan(text().indexOf("Copy token"));
  expect(text()).toContain("Share Canvas with Agent");
  expect(text()).not.toContain("credential");

  click("Copy token");
  click("Copy add-server command");
  click("Done");
  expect(execute.mock.calls).toEqual([
    [ACTION_IDS.mcp_copy_connect_token],
    [ACTION_IDS.mcp_copy_connect_command, steps.add_server],
    [ACTION_IDS.mcp_close_connect],
  ]);
});

it("names the vault folder for Claude Code on this machine only", () => {
  const { vault } = render();
  click("Claude Code");
  expect(text()).toContain(`Run it in ${String(vault.path)}.`);
  click("SSH host");
  expect(text()).not.toContain("Run it in");
});

it("skips the add step when the vault has the entry", () => {
  const { vault } = render({ configured: true });
  expect(text()).not.toContain("skip this step");
  click("Claude Code");
  expect(text()).toContain(`The folder ${String(vault.path)} already has`);
  expect(text()).toContain("skip this step");
  click("SSH host");
  expect(text()).not.toContain("skip this step");
});

it("shows the steps with no vault open", () => {
  render({ vault: false });
  click("Claude Code");
  expect(commands()).toHaveLength(2);
  expect(text()).not.toContain("Run it in");
});

it.each([true, false])(
  "opens the setting while it is off (server runs: %s)",
  (running) => {
    const { execute } = render({ enabled: false, running });
    expect(text()).toContain("MCP server setting is off");
    expect(text()).not.toContain("Start MCP server");
    expect(text()).not.toContain("MCP server running");
    click("Open the setting");
    expect(execute).toHaveBeenCalledExactlyOnceWith(
      ACTION_IDS.mcp_open_connect_setting,
    );
  },
);

it("offers to start a stopped server", () => {
  const { execute } = render({ running: false });
  expect(text()).toContain("agents can't reach your notes");
  click("Start MCP server");
  expect(execute).toHaveBeenCalledExactlyOnceWith(
    ACTION_IDS.mcp_start_connect_server,
  );
});
