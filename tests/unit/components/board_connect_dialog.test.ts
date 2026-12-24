/**
 * @vitest-environment jsdom
 */
import { afterEach, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import AgentConnectDialog from "$lib/features/mcp/ui/agent_connect_dialog.svelte";
import { agent_connect_steps } from "$lib/features/mcp/domain/agent_connect_steps";

let cleanup: (() => void) | null = null;

afterEach(() => {
  cleanup?.();
  cleanup = null;
  document.body.innerHTML = "";
});

async function render(
  props: { server_state?: "running" | "stopped"; port?: number | null } = {},
) {
  const callbacks = {
    on_copy_credential: vi.fn(),
    on_copy_command: vi.fn(),
    on_start_server: vi.fn(),
    on_close: vi.fn(),
  };
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(AgentConnectDialog, {
    target,
    props: {
      open: true,
      target: { kind: "board", path: "Projects/Plan.canvas" },
      server_state: "running",
      port: 4000,
      ...props,
      ...callbacks,
    },
  });
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
  cleanup = () => {
    void unmount(app);
    target.remove();
  };
  return callbacks;
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find(
    (b) =>
      b.getAttribute("aria-label") === label || b.textContent.trim() === label,
  );
  if (!found) throw new Error(`no button labelled ${label}`);
  return found;
}

function click(label: string) {
  button(label).click();
  flushSync();
}

function commands(): string[] {
  return [...document.querySelectorAll("pre")].map((el) => el.textContent);
}

it("shows the local Codex steps for the shared board by default", async () => {
  const callbacks = await render();
  const local = agent_connect_steps("board", 4000, "local", "codex");
  expect(document.body.textContent).toContain("Plan.canvas is shared");
  expect(document.body.textContent).toContain(
    "MCP server running on port 4000.",
  );
  expect(commands()).toEqual([local.add_server, local.start_session]);
  click("Copy add-server command");
  click("Copy credential");
  expect(callbacks.on_copy_command).toHaveBeenCalledWith(local.add_server);
  expect(callbacks.on_copy_credential).toHaveBeenCalledOnce();
});

it("adds the tunnel step and Claude Code commands for an SSH agent", async () => {
  const callbacks = await render();
  click("SSH host");
  click("Claude Code");
  const remote = agent_connect_steps("board", 4000, "ssh", "claude");
  expect(button("SSH host").getAttribute("aria-pressed")).toBe("true");
  expect(commands()).toEqual([
    remote.tunnel,
    remote.add_server,
    remote.start_session,
  ]);
  click("Copy tunnel command");
  expect(callbacks.on_copy_command).toHaveBeenCalledWith(remote.tunnel);
});

it("offers to start a stopped server and hides steps without a port", async () => {
  const callbacks = await render({ server_state: "stopped", port: null });
  expect(document.querySelector('[role="alert"]')?.textContent).toContain(
    "The MCP server is off",
  );
  expect(commands()).toEqual([]);
  click("Start MCP server");
  expect(callbacks.on_start_server).toHaveBeenCalledOnce();
  click("Done");
  expect(callbacks.on_close).toHaveBeenCalled();
});
