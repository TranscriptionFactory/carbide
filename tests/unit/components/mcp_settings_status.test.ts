/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import { McpSettings, McpStore } from "$lib/features/mcp";
import type { McpStatusInfo } from "$lib/features/mcp";

const context = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("$lib/app/context/app_context.svelte", () => ({
  use_app_context: () => context.current,
}));

let component: Record<string, unknown> | null = null;

afterEach(() => {
  if (component) void unmount(component);
  component = null;
  document.body.innerHTML = "";
});

function render_status(
  saved_enabled: boolean,
  info: McpStatusInfo,
  draft_enabled = saved_enabled,
) {
  const mcp = new McpStore();
  mcp.set_status(info);
  context.current = {
    stores: {
      mcp,
      vault: { vault: null },
      ui: { editor_settings: { mcp_enabled: saved_enabled } },
    },
    services: { mcp: { refresh_setup_status: () => Promise.resolve() } },
  };
  component = mount(McpSettings, {
    target: document.body,
    props: { mcp_enabled: draft_enabled, on_toggle_mcp: () => {} },
  });
  flushSync();
  const badge = document.querySelector(".McpSettings__status-badge");
  return {
    badge: badge?.textContent.trim(),
    text: badge?.parentElement?.textContent ?? "",
  };
}

const running: McpStatusInfo = { status: "running", transport: "http:3457" };

it("shows the port while the server runs", () => {
  const { badge, text } = render_status(true, running);
  expect(badge).toBe("running");
  expect(text).toContain("running on port 3457");
});

it("shows off while the setting is off, also when the listener runs", () => {
  const { badge, text } = render_status(false, running);
  expect(badge).toBe("off");
  expect(text).toContain("External AI clients are refused");
});

it("keeps the status of the saved setting until a change is saved", () => {
  expect(render_status(true, running, false).badge).toBe("running");
});

it("keeps off until a switch to on is saved", () => {
  expect(render_status(false, running, true).badge).toBe("off");
});

it("shows the cause of a failed start", () => {
  const { badge, text } = render_status(true, {
    status: "failed",
    transport: null,
    error: "The MCP server could not use port 3457",
  });
  expect(badge).toBe("failed");
  expect(text).toContain("could not use port 3457");
});
