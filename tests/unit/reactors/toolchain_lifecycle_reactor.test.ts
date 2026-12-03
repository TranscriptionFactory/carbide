// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import {
  SETTINGS_TAB_ID,
  SETTINGS_TAB_TITLE,
} from "$lib/features/tab/domain/settings_tab";
import { create_toolchain_lifecycle_reactor } from "$lib/reactors/toolchain_lifecycle.reactor.svelte";
import type { ToolchainService } from "$lib/features/toolchain";

function create_setup() {
  const ui = new UIStore();
  const tabs = new TabStore();
  const load = vi.fn(() => Promise.resolve());
  const service = { load } as unknown as ToolchainService;
  const stop = create_toolchain_lifecycle_reactor(ui, tabs, service);
  return { ui, tabs, load, stop };
}

function show_settings(tabs: TabStore) {
  tabs.open_settings_tab(SETTINGS_TAB_ID, SETTINGS_TAB_TITLE);
}

describe("toolchain lifecycle reactor", () => {
  it("loads tools only when the Tools group of the active Settings tab is shown", () => {
    const { ui, tabs, load, stop } = create_setup();
    flushSync();
    expect(load).not.toHaveBeenCalled();

    show_settings(tabs);
    ui.settings_dialog.active_category = "editor";
    flushSync();
    expect(load).not.toHaveBeenCalled();

    ui.settings_dialog.active_category = "tools";
    flushSync();
    expect(load).toHaveBeenCalledTimes(1);
    stop();
  });

  it("does not load while the Settings tab is open but another tab is active", () => {
    const { ui, tabs, load, stop } = create_setup();
    ui.settings_dialog.active_category = "tools";
    show_settings(tabs);
    tabs.open_bases_tab("__bases__", "Bases");
    flushSync();
    load.mockClear();

    ui.settings_dialog.active_category = "editor";
    ui.settings_dialog.active_category = "tools";
    flushSync();

    expect(load).not.toHaveBeenCalled();
    stop();
  });

  it("reloads each time the pane is shown again", () => {
    const { ui, tabs, load, stop } = create_setup();
    ui.settings_dialog.active_category = "tools";

    show_settings(tabs);
    flushSync();
    tabs.open_bases_tab("__bases__", "Bases");
    flushSync();
    show_settings(tabs);
    flushSync();

    expect(load).toHaveBeenCalledTimes(2);
    stop();
  });

  it("does not reload when a setting is edited while the pane is shown", () => {
    const { ui, tabs, load, stop } = create_setup();
    ui.settings_dialog.active_category = "tools";
    show_settings(tabs);
    flushSync();
    ui.settings_dialog = {
      ...ui.settings_dialog,
      current_settings: {
        ...ui.settings_dialog.current_settings,
        lint_enabled: !ui.settings_dialog.current_settings.lint_enabled,
      },
    };
    flushSync();

    expect(load).toHaveBeenCalledTimes(1);
    stop();
  });
});
