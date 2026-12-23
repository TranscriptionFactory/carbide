/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
vi.mock(
  "$lib/app/bootstrap/ui/workspace_layout.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
vi.mock(
  "$lib/features/window/ui/custom_title_bar.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
import AppShell from "$lib/app/bootstrap/ui/app_shell.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { DEFAULT_HOTKEYS } from "$lib/features/hotkey";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync } from "../helpers/svelte_client_runtime";

type Stores = ReturnType<typeof create_app_stores>;

const SCROLL_LOCK_RELEASE_MS = 50;
let cleanup = () => {};

beforeEach(stub_match_media);
afterEach(async () => {
  cleanup();
  await new Promise((resolve) => setTimeout(resolve, SCROLL_LOCK_RELEASE_MS));
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

function render_shell() {
  const stores = create_app_stores();
  stores.vault.set_vault(create_test_vault());
  stores.ui.set_hotkeys_config({ bindings: DEFAULT_HOTKEYS });
  stores.tab.open_document_tab("a.pdf", "a", "pdf");
  const execute = vi.fn().mockResolvedValue(undefined);
  const view = render_with_app_context(AppShell, {
    app_context: {
      stores,
      services: {},
      action_registry: { execute },
    } as never,
  });
  cleanup = () => {
    view.cleanup();
  };
  const close_tab_runs = () => {
    execute.mockClear();
    const event = new KeyboardEvent("keydown", {
      key: "w",
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
    return execute.mock.calls.some(([id]) => id === ACTION_IDS.tab_close);
  };
  return { stores, close_tab_runs };
}

const DIALOGS: Array<[string, (stores: Stores, open: boolean) => void]> = [
  ["vault dashboard", (stores, open) => (stores.ui.vault_dashboard = { open })],
  ["view switcher", (stores, open) => (stores.ui.sidebar_switcher = { open })],
  ["quick capture", (stores, open) => (stores.ui.quick_capture_open = open)],
  ["query builder", (stores, open) => (stores.ui.query_builder_open = open)],
  ["web clip", (stores, open) => (stores.ui.clip_web_page_dialog.open = open)],
  ["PDF export", (stores, open) => (stores.ui.pdf_export_dialog.open = open)],
  ["checkpoint", (stores, open) => (stores.ui.checkpoint_dialog.open = open)],
  ["add remote", (stores, open) => (stores.ui.add_remote_dialog.open = open)],
  ["help", (stores, open) => (stores.ui.help_dialog.open = open)],
  ["welcome", (stores, open) => (stores.ui.welcome_dialog = { open })],
  [
    "native file dialog",
    (stores, open) => {
      stores.ui.set_system_dialog_open(open);
    },
  ],
];

describe("global hotkeys behind a dialog", () => {
  it.each(DIALOGS)("%s holds Ctrl+W until it closes", (_, set_open) => {
    const { stores, close_tab_runs } = render_shell();
    expect(close_tab_runs()).toBe(true);

    flushSync(() => {
      set_open(stores, true);
    });
    expect(close_tab_runs()).toBe(false);

    flushSync(() => {
      set_open(stores, false);
    });
    expect(close_tab_runs()).toBe(true);
  });

  it("holds the keys for a dialog that no store knows", () => {
    const { close_tab_runs } = render_shell();
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    dialog.setAttribute("aria-modal", "true");
    dialog.dataset.state = "open";
    document.body.append(dialog);
    expect(close_tab_runs()).toBe(false);

    dialog.dataset.state = "closed";
    expect(close_tab_runs()).toBe(true);
  });

  it("does not hold the keys for a popover, which is not modal", () => {
    const { close_tab_runs } = render_shell();
    const popover = document.createElement("div");
    popover.setAttribute("role", "dialog");
    document.body.append(popover);
    expect(close_tab_runs()).toBe(true);
  });

  it("lets a hotkey act while the omnibar is open", () => {
    const { stores, close_tab_runs } = render_shell();
    flushSync(() => {
      stores.ui.omnibar = { ...stores.ui.omnibar, open: true };
    });
    expect(close_tab_runs()).toBe(true);
  });
});
