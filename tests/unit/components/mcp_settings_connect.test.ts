/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import { McpSettings, McpStore } from "$lib/features/mcp";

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

it("offers one guided path for an agent of any client", () => {
  const execute = vi.fn(() => Promise.resolve());
  context.current = {
    stores: {
      mcp: new McpStore(),
      vault: { vault: null },
      ui: { editor_settings: { mcp_enabled: true } },
    },
    services: { mcp: { refresh_setup_status: () => Promise.resolve() } },
    action_registry: { execute },
  };
  component = mount(McpSettings, {
    target: document.body,
    props: { mcp_enabled: true, on_toggle_mcp: () => {} },
  });
  flushSync();

  const button = [...document.querySelectorAll("button")].find((element) =>
    element.textContent.includes("Connect an agent"),
  );
  expect(button).toBeDefined();
  expect(document.body.textContent).toContain("Codex");

  button?.click();
  expect(execute).toHaveBeenCalledExactlyOnceWith("mcp.open_connect");
});
