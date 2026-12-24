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
vi.mock(import("$lib/shared/utils/detect_platform"), async (original) => ({
  ...(await original()),
  is_tauri: false,
}));
const { listen } = vi.hoisted(() => ({ listen: vi.fn() }));
vi.mock("@tauri-apps/api/webviewWindow", () => ({
  getCurrentWebviewWindow: () => ({ listen }),
}));
import AppShell from "$lib/app/bootstrap/ui/app_shell.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { app_menu_action_ids, DEFAULT_HOTKEYS } from "$lib/features/hotkey";
import { create_menu_action_reactor } from "$lib/reactors/menu_action.reactor.svelte";
import * as detect_platform from "$lib/shared/utils/detect_platform";
import { stub_match_media } from "../helpers/chat_panel_fixture";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync } from "../helpers/svelte_client_runtime";

type Stores = ReturnType<typeof create_app_stores>;

const SCROLL_LOCK_RELEASE_MS = 50;
const OPEN_MODAL = '[aria-modal="true"][data-state="open"]';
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
  let send_menu_event: (event: { payload: string }) => void = () => {
    throw new Error("the reactor did not listen for menu-action");
  };
  listen.mockImplementation(
    (_event: string, handler: typeof send_menu_event) => {
      send_menu_event = handler;
      return Promise.resolve(vi.fn());
    },
  );
  vi.mocked(detect_platform).is_tauri = true;
  const stop = create_menu_action_reactor(
    (action_id) => void execute(action_id),
    stores.ui,
  );
  vi.mocked(detect_platform).is_tauri = false;
  const view = render_with_app_context(AppShell, {
    app_context: {
      stores,
      services: {},
      action_registry: { execute },
    } as never,
  });
  cleanup = () => {
    stop();
    view.cleanup();
  };
  const choose = (action_id: string): string[] => {
    execute.mockClear();
    flushSync(() => {
      send_menu_event({ payload: action_id });
    });
    return execute.mock.calls.map(([id]) => id as string);
  };
  return { stores, choose };
}

function open_dialog(stores: Stores, open: (stores: Stores) => void) {
  flushSync(() => {
    open(stores);
  });
  expect(document.querySelector(OPEN_MODAL)).not.toBeNull();
}

const open_vault_dialog = (stores: Stores) => {
  stores.ui.change_vault = { ...stores.ui.change_vault, open: true };
};
const open_pdf_dialog = (stores: Stores) => {
  stores.ui.pdf_export_dialog.open = true;
};
const open_tab_close_confirm = (stores: Stores) => {
  stores.ui.tab_close_confirm = { ...stores.ui.tab_close_confirm, open: true };
};
const open_omnibar = (stores: Stores) => {
  stores.ui.omnibar = { ...stores.ui.omnibar, open: true };
};

const HELD_ACTIONS = app_menu_action_ids().filter(
  (id) => id !== ACTION_IDS.window_open_new && id !== ACTION_IDS.tab_close,
);

describe("native menu actions behind a dialog", () => {
  it("runs each menu action while no dialog is open", () => {
    const { choose } = render_shell();
    for (const id of app_menu_action_ids()) expect(choose(id)).toEqual([id]);
  });

  it.each(HELD_ACTIONS)("holds %s until the dialog closes", (id) => {
    const { stores, choose } = render_shell();
    open_dialog(stores, open_pdf_dialog);
    expect(choose(id)).toEqual([]);

    flushSync(() => {
      stores.ui.pdf_export_dialog.open = false;
    });
    expect(choose(id)).toEqual([id]);
  });

  it("opens a new window while a dialog is open", () => {
    const { stores, choose } = render_shell();
    open_dialog(stores, open_pdf_dialog);
    expect(choose(ACTION_IDS.window_open_new)).toEqual([
      ACTION_IDS.window_open_new,
    ]);
  });

  it.each([
    ["vault", open_vault_dialog, ACTION_IDS.vault_close_change],
    ["PDF export", open_pdf_dialog, ACTION_IDS.document_export_pdf_cancel],
    ["unsaved tab", open_tab_close_confirm, ACTION_IDS.tab_cancel_close],
  ])("Close Tab closes the %s dialog, not the tab", (_, open, close_id) => {
    const { stores, choose } = render_shell();
    open_dialog(stores, open);
    expect(choose(ACTION_IDS.tab_close)).toEqual([close_id]);
  });

  it("Close Tab closes only the top one of two dialogs", () => {
    const { stores, choose } = render_shell();
    open_dialog(stores, open_vault_dialog);
    open_dialog(stores, open_pdf_dialog);
    expect(choose(ACTION_IDS.tab_close)).toEqual([
      ACTION_IDS.document_export_pdf_cancel,
    ]);
  });

  it("Close Tab closes the tab again after it closed the dialog", () => {
    const { stores, choose } = render_shell();
    open_dialog(stores, (s) => (s.ui.quick_capture_open = true));
    expect(choose(ACTION_IDS.tab_close)).toEqual([]);
    expect(stores.ui.quick_capture_open).toBe(false);
    expect(choose(ACTION_IDS.tab_close)).toEqual([ACTION_IDS.tab_close]);
  });

  it("holds the actions while a native file dialog is open over a dialog", () => {
    const { stores, choose } = render_shell();
    open_dialog(stores, open_pdf_dialog);
    stores.ui.set_system_dialog_open(true);
    expect(choose(ACTION_IDS.note_create)).toEqual([]);
    expect(choose(ACTION_IDS.tab_close)).toEqual([]);
  });

  it("leaves the hotkey recorder open and closes no tab behind it", () => {
    const { stores, choose } = render_shell();
    open_dialog(stores, (s) => (s.ui.hotkey_recorder.open = true));
    expect(choose(ACTION_IDS.tab_close)).toEqual([]);
    expect(stores.ui.hotkey_recorder.open).toBe(true);
  });

  it("runs the actions while only the omnibar is open", () => {
    const { stores, choose } = render_shell();
    open_dialog(stores, open_omnibar);
    for (const id of app_menu_action_ids()) expect(choose(id)).toEqual([id]);
  });

  it("holds the actions while a dialog is open over the omnibar", () => {
    const { stores, choose } = render_shell();
    open_dialog(stores, open_omnibar);
    open_dialog(stores, open_tab_close_confirm);
    expect(choose(ACTION_IDS.note_create)).toEqual([]);
    expect(choose(ACTION_IDS.tab_close)).toEqual([ACTION_IDS.tab_cancel_close]);
  });
});
