import { describe, expect, it } from "vitest";
import {
  APP_MENU,
  DEFAULT_HOTKEYS,
  app_menu_action_ids,
  build_menu_accelerators,
} from "$lib/features/hotkey";
import type { HotkeyConfig } from "$lib/features/hotkey";
import {
  COMMANDS_REGISTRY,
  is_sidebar_view_command,
} from "$lib/features/search/domain/search_commands";
import { COMMAND_TO_ACTION_ID } from "$lib/features/search/application/omnibar_actions";
import { registered_action_ids } from "../helpers/registered_action_ids";

const registered = registered_action_ids();
const default_config: HotkeyConfig = { bindings: DEFAULT_HOTKEYS };

function effective_key(config: HotkeyConfig, action_id: string) {
  return (
    config.bindings.find((binding) => binding.action_id === action_id)?.key ??
    null
  );
}

function rebind(action_id: string, key: string | null): HotkeyConfig {
  return {
    bindings: DEFAULT_HOTKEYS.map((binding) =>
      binding.action_id === action_id ? { ...binding, key } : binding,
    ),
  };
}

describe("registered action scan", () => {
  it("finds plain and ternary registrations and rejects unknown ids", () => {
    expect(registered.has("tab.toggle_split")).toBe(true);
    expect(registered.has("file.request_rename")).toBe(true);
    expect(registered.has("file.request_delete")).toBe(true);
    expect(registered.has("split_view.toggle")).toBe(false);
  });
});

describe("native menu", () => {
  it("only names registered actions", () => {
    const unregistered = app_menu_action_ids().filter(
      (id) => !registered.has(id),
    );
    expect(unregistered).toEqual([]);
  });

  it("lists each action once", () => {
    const ids = app_menu_action_ids();
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("carries no accelerator of its own", () => {
    const allowed_keys = new Set(["kind", "id", "label", "role"]);
    for (const submenu of APP_MENU) {
      for (const item of submenu.items) {
        const extra = Object.keys(item).filter((key) => !allowed_keys.has(key));
        expect(extra, `${submenu.label}: ${JSON.stringify(item)}`).toEqual([]);
      }
    }
  });

  it("gives every item the effective binding of its action", () => {
    const accelerators = build_menu_accelerators(default_config);
    for (const id of app_menu_action_ids()) {
      expect(accelerators[id] ?? null, id).toBe(
        effective_key(default_config, id),
      );
    }
  });

  it("matches the default hotkeys that used to drift", () => {
    const accelerators = build_menu_accelerators(default_config);
    expect(accelerators["omnibar.toggle"]).toBe("CmdOrCtrl+Shift+P");
    expect(accelerators["ui.toggle_outline_panel"]).toBe("CmdOrCtrl+Shift+F");
    expect(accelerators["omnibar.open_all_vaults"]).toBe("CmdOrCtrl+Shift+O");
  });

  it("follows a rebind", () => {
    const accelerators = build_menu_accelerators(
      rebind("omnibar.toggle", "CmdOrCtrl+P"),
    );
    expect(accelerators["omnibar.toggle"]).toBe("CmdOrCtrl+P");
  });

  it("drops the accelerator of a cleared binding", () => {
    const accelerators = build_menu_accelerators(
      rebind("omnibar.toggle", null),
    );
    expect(accelerators).not.toHaveProperty("omnibar.toggle");
  });

  it("offers back and forward", () => {
    expect(app_menu_action_ids()).toEqual(
      expect.arrayContaining(["navigation.back", "navigation.forward"]),
    );
  });
});

describe("default hotkeys", () => {
  it("only bind registered actions", () => {
    const unregistered = DEFAULT_HOTKEYS.map(
      (binding) => binding.action_id,
    ).filter((id) => !registered.has(id));
    expect(unregistered).toEqual([]);
  });
});

describe("command palette", () => {
  it("maps every command id to a registered action", () => {
    const unregistered = Object.entries(COMMAND_TO_ACTION_ID).filter(
      ([, action_id]) => !registered.has(action_id),
    );
    expect(unregistered).toEqual([]);
  });

  it("resolves every listed command to a registered action", () => {
    const unresolved = COMMANDS_REGISTRY.filter(
      (command) => !is_sidebar_view_command(command.id),
    )
      .filter((command) => {
        const action_id = COMMAND_TO_ACTION_ID[command.id] ?? command.id;
        return !registered.has(action_id);
      })
      .map((command) => command.id);
    expect(unresolved).toEqual([]);
  });
});
