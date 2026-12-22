/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);
vi.mock(
  "$lib/app/bootstrap/ui/app_shell_dialogs.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
vi.mock(
  "$lib/app/bootstrap/ui/workspace_layout.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
vi.mock(
  "$lib/features/window/ui/custom_title_bar.svelte",
  async () => import("../helpers/ui_stubs/dialog_fragment.svelte"),
);
vi.mock(
  "$lib/features/settings/ui/settings_tab.svelte",
  async () => import("../helpers/ui_stubs/settings_tab_stub.svelte"),
);
import AppShell from "$lib/app/bootstrap/ui/app_shell.svelte";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { SETTINGS_TAB_ID, SETTINGS_TAB_TITLE } from "$lib/features/tab";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";
import { flushSync } from "../helpers/svelte_client_runtime";

let cleanup = () => {};
afterEach(() => {
  cleanup();
});

function render_shell() {
  const stores = create_app_stores();
  const execute = vi.fn().mockResolvedValue(undefined);
  const view = render_with_app_context(AppShell, {
    app_context: { stores, action_registry: { execute } as never },
  });
  cleanup = () => {
    view.cleanup();
  };
  const find = (selector: string) =>
    view.target.querySelector<HTMLElement>(selector);
  return {
    stores,
    execute,
    settings: () => find('[data-testid="settings-tab-stub"]'),
    launcher: () => find(".VaultLauncher"),
    back: () => find('[data-testid="launcher-settings-back"]'),
    open_settings_tab: () => {
      flushSync(() => {
        stores.tab.open_settings_tab(SETTINGS_TAB_ID, SETTINGS_TAB_TITLE);
      });
    },
  };
}

describe("Settings on the launcher", () => {
  it("replaces the launcher while the Settings tab is open", () => {
    const view = render_shell();
    expect(view.launcher()).not.toBeNull();

    view.open_settings_tab();
    expect(view.settings()).not.toBeNull();
    expect(view.launcher()).toBeNull();

    flushSync(() => {
      view.stores.tab.close_tab(SETTINGS_TAB_ID);
    });
    expect(view.settings()).toBeNull();
    expect(view.launcher()).not.toBeNull();
  });

  it("closes the Settings tab with Back", () => {
    const view = render_shell();
    view.open_settings_tab();
    view.back()?.click();

    expect(view.execute).toHaveBeenCalledWith(
      ACTION_IDS.tab_close,
      SETTINGS_TAB_ID,
    );
  });

  it("leaves Settings to the workspace when a vault is open", () => {
    const view = render_shell();
    flushSync(() => {
      view.stores.vault.set_vault(create_test_vault());
    });
    view.open_settings_tab();

    expect(view.settings()).toBeNull();
    expect(view.launcher()).toBeNull();
  });
});
