/** @vitest-environment jsdom */
import { afterEach, beforeEach, expect, it, vi } from "vitest";

type CloseEvent = { preventDefault: () => void };

const { fake_window, app } = vi.hoisted(() => ({
  fake_window: {
    label: "main",
    onCloseRequested:
      vi.fn<(handler: (event: CloseEvent) => void) => Promise<() => void>>(),
  },
  app: {
    destroy: vi.fn(),
    action_registry: { execute: vi.fn().mockResolvedValue(undefined) },
    stores: {} as Record<string, unknown>,
  },
}));

vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => fake_window,
}));
vi.mock("$lib/app/create_prod_ports", () => ({
  create_prod_ports: () => ({
    slash_command_provider: { set_provider: vi.fn() },
    ai_inline_handler: {},
    query_runner: {},
    frontmatter_widget: {},
    tag_pill_menu: {},
    inline_html_trust: {},
  }),
}));
vi.mock("$lib/app/di/create_app_context", () => ({
  create_app_context: () => app,
}));
vi.mock(
  "$lib/app/bootstrap/ui/app_shell.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
vi.mock(
  "$lib/app/bootstrap/ui/viewer_shell.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
vi.mock(
  "$lib/features/git/ui/version_history_dialog.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);

import Page from "../../../src/routes/+page.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";

let cleanup = () => {};

beforeEach(() => {
  vi.clearAllMocks();
  fake_window.onCloseRequested.mockResolvedValue(() => {});
  app.stores = create_app_stores() as unknown as Record<string, unknown>;
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

function close_window(label: string, query: string) {
  fake_window.label = label;
  window.history.replaceState(null, "", `/?${query}`);
  const page = mount(Page, { target: document.body });
  flushSync();
  cleanup = () => void unmount(page);

  const handler = fake_window.onCloseRequested.mock.calls[0]?.[0];
  if (!handler) throw new Error("no close handler");
  const event = { preventDefault: vi.fn() };
  handler(event);
  return event;
}

it("asks for unsaved changes, then closes, in a second full window", () => {
  const event = close_window(
    "main-1766500000000",
    "window_kind=main&vault_path=%2Fvaults%2Fa",
  );
  expect(event.preventDefault).toHaveBeenCalledTimes(1);
  expect(app.action_registry.execute.mock.calls).toEqual([
    [ACTION_IDS.app_close_requested],
  ]);
});

it("leaves the main window to the close-to-tray rule of the backend", () => {
  const event = close_window("main", "");
  expect(event.preventDefault).toHaveBeenCalledTimes(1);
  expect(app.action_registry.execute).not.toHaveBeenCalled();
});

it("closes a viewer window at once", () => {
  const event = close_window(
    "viewer-1766500000000",
    "window_kind=viewer&vault_path=%2Fvaults%2Fa&file_path=b.pdf",
  );
  expect(event.preventDefault).not.toHaveBeenCalled();
  expect(app.destroy).toHaveBeenCalledTimes(1);
});
