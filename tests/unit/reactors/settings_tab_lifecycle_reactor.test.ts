// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import {
  SETTINGS_TAB_ID,
  SETTINGS_TAB_TITLE,
} from "$lib/features/tab/domain/settings_tab";
import { create_settings_tab_lifecycle_reactor } from "$lib/reactors/settings_tab_lifecycle.reactor.svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";

function create_setup() {
  const ui = new UIStore();
  const tabs = new TabStore();
  tabs.open_settings_tab(SETTINGS_TAB_ID, SETTINGS_TAB_TITLE);
  ui.settings_dialog = { ...ui.settings_dialog, draft_loaded: true };
  const execute = vi.fn().mockResolvedValue(undefined);
  const registry = { execute } as unknown as ActionRegistry;
  const stop = create_settings_tab_lifecycle_reactor(ui, tabs, registry);
  flushSync();
  const settings_tab_dirty = () =>
    tabs.tabs.find((t) => t.id === SETTINGS_TAB_ID)?.is_dirty;
  return { ui, tabs, stop, settings_tab_dirty, execute };
}

describe("settings tab lifecycle reactor: dirty dot", () => {
  it("leaves a Settings tab with an unchanged draft clean", () => {
    const { stop, settings_tab_dirty } = create_setup();

    expect(settings_tab_dirty()).toBe(false);
    stop();
  });

  it.each([
    [
      "an edited setting",
      (ui: UIStore) => {
        ui.settings_dialog.has_unsaved_changes = true;
      },
    ],
    [
      "an edited git remote",
      (ui: UIStore) => {
        ui.settings_dialog.git_remote_url = "git@example.com:vault.git";
      },
    ],
    [
      "a drafted hotkey",
      (ui: UIStore) => {
        ui.settings_dialog.hotkey_draft_overrides = [
          { action_id: "note.request_save", key: "CmdOrCtrl+Shift+S" },
        ];
      },
    ],
    [
      "a theme draft",
      (ui: UIStore) => {
        ui.theme_has_draft = true;
      },
    ],
  ])(
    "marks the tab dirty for %s and clean again once it matches",
    (_, edit) => {
      const { ui, stop, settings_tab_dirty } = create_setup();

      edit(ui);
      flushSync();
      expect(settings_tab_dirty()).toBe(true);

      ui.settings_dialog = {
        ...ui.settings_dialog,
        has_unsaved_changes: false,
        git_remote_url: "",
        hotkey_draft_overrides: [],
        current_settings: { ...DEFAULT_EDITOR_SETTINGS },
      };
      ui.theme_has_draft = false;
      flushSync();
      expect(settings_tab_dirty()).toBe(false);
      stop();
    },
  );

  it("never marks the tab dirty before its draft is loaded", () => {
    const { ui, stop, settings_tab_dirty } = create_setup();
    ui.hotkey_overrides = [
      { action_id: "note.request_save", key: "CmdOrCtrl+Shift+S" },
    ];
    ui.settings_dialog.draft_loaded = false;
    flushSync();

    expect(settings_tab_dirty()).toBe(false);
    stop();
  });
});

describe("settings tab lifecycle reactor: draft release", () => {
  it("discards the draft whenever the Settings tab leaves the tab list", () => {
    const { tabs, stop, execute } = create_setup();
    tabs.open_bases_tab("__bases__", "Bases");
    flushSync();

    tabs.close_tab(SETTINGS_TAB_ID);
    flushSync();

    expect(execute).toHaveBeenCalledWith(ACTION_IDS.settings_close);
    expect(execute).toHaveBeenCalledTimes(1);
    stop();
  });

  it("leaves the draft alone while the Settings tab stays open", () => {
    const { tabs, stop, execute } = create_setup();

    tabs.open_bases_tab("__bases__", "Bases");
    tabs.close_tab("__bases__");
    flushSync();

    expect(execute).not.toHaveBeenCalled();
    stop();
  });

  it("does nothing when the tab goes away with no draft loaded", () => {
    const { ui, tabs, stop, execute } = create_setup();
    ui.settings_dialog.draft_loaded = false;

    tabs.close_tab(SETTINGS_TAB_ID);
    flushSync();

    expect(execute).not.toHaveBeenCalled();
    stop();
  });
});
