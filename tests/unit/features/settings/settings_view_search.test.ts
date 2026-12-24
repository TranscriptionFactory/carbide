/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComponentProps } from "svelte";
import SettingsView from "$lib/features/settings/ui/settings_view.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import type { Theme } from "$lib/shared/types/theme";
import type { AssistantPermissionPort } from "$lib/features/assistant";
import { flushSync, mount, unmount } from "../../helpers/svelte_client_runtime";

type ViewProps = ComponentProps<typeof SettingsView>;

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const noop = () => {};
const cleanups: (() => void)[] = [];

function base_props(): ViewProps {
  const theme = { id: "light", name: "Light" } as Theme;
  return {
    editor_settings: DEFAULT_EDITOR_SETTINGS,
    folder_paths: [],
    git_enabled: false,
    git_remote_url: "",
    active_category: "general",
    focus_setting_id: null,
    is_saving: false,
    has_unsaved_changes: false,
    error: null,
    hotkeys_config: { bindings: [] },
    user_themes: [],
    active_theme: theme,
    on_update_settings: noop,
    on_git_remote_url_change: noop,
    on_category_change: noop,
    on_focus_setting_consumed: noop,
    on_save: noop,
    on_cancel: noop,
    on_hotkey_edit: noop,
    on_hotkey_clear: noop,
    on_hotkey_reset_single: noop,
    on_hotkey_reset_all: noop,
    on_theme_switch: noop,
    on_theme_create: noop,
    on_theme_duplicate: noop,
    on_theme_rename: noop,
    on_theme_delete: noop,
    on_theme_update: noop,
    color_scheme_preference: "system",
    system_light_theme_id: "light",
    system_dark_theme_id: "dark",
    on_theme_set_color_scheme_preference: noop,
    on_theme_set_system_themes: noop,
    lsp_config_status: null,
    on_lsp_open_config: noop,
    on_lsp_reset_config: noop,
    permissions: {} as AssistantPermissionPort,
    storage_stats: null,
    storage_loading: false,
    on_refresh_storage_stats: noop,
    on_cleanup_orphaned_dbs: noop,
    on_clear_embedding_cache: noop,
    on_purge_asset_caches: noop,
    on_reindex_vault: noop,
    on_rebuild_embeddings: noop,
    is_reindexing: false,
    is_rebuilding_embeddings: false,
    toolchain_tools: [],
    on_toolchain_install: noop,
    on_toolchain_uninstall: noop,
    on_ai_provider_detect: () => Promise.reject(new Error("unused")),
    on_ai_provider_test: () => Promise.reject(new Error("unused")),
    on_ai_key_set: () => Promise.resolve(),
    on_ai_key_clear: () => Promise.resolve(),
    on_ai_key_hint: () => Promise.resolve(null),
  };
}

function render_view(overrides: Partial<ViewProps> = {}) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const props = { ...base_props(), ...overrides };
  const app = mount(SettingsView, { target, props });
  flushSync();
  cleanups.push(() => {
    void unmount(app);
    target.remove();
  });
  return props;
}

function search_input(): HTMLInputElement {
  const input = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search settings"]',
  );
  if (!input) throw new Error("Search box did not render");
  return input;
}

function type_query(value: string) {
  const input = search_input();
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

function press(target: Element, init: KeyboardEventInit) {
  target.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, cancelable: true, ...init }),
  );
  flushSync();
}

function result_labels(): string[] {
  return [...document.querySelectorAll('[role="option"]')].map(
    (option) =>
      option.querySelector(".SettingsView__label")?.textContent.trim() ?? "",
  );
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  if (!Element.prototype.scrollIntoView) {
    Element.prototype.scrollIntoView = () => {};
  }
});

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  flushSync();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("settings view search", () => {
  it("shows the active group until something is typed", () => {
    render_view();

    expect(document.querySelector("h2")?.textContent).toBe("General");
    expect(result_labels()).toEqual([]);
  });

  it("lists matching settings from every group with their location", () => {
    render_view({ active_category: "terminal" });

    type_query("autosave");

    expect(result_labels().slice(0, 2).sort()).toEqual([
      "Autosave",
      "Autosave Delay",
    ]);
    expect(
      document.querySelector(".SettingsView__result-location")?.textContent,
    ).toBe("General ▸ Saving");
  });

  it("says so when nothing matches", () => {
    render_view();

    type_query("zzzzqqqq");

    expect(result_labels()).toEqual([]);
    expect(document.body.textContent).toContain('No settings match "zzzzqqqq"');
  });

  it("opens the highlighted result's group on Enter and does not save", () => {
    const on_category_change = vi.fn();
    const on_save = vi.fn();
    render_view({
      active_category: "terminal",
      has_unsaved_changes: true,
      on_category_change,
      on_save,
    });

    type_query("vim navigation");
    press(search_input(), { key: "Enter" });

    expect(on_category_change).toHaveBeenCalledWith("keyboard");
    expect(on_save).not.toHaveBeenCalled();
    expect(search_input().value).toBe("");
  });

  it("moves the selection with the arrow keys", () => {
    const on_category_change = vi.fn();
    render_view({ on_category_change });

    type_query("autosave");
    const second = result_labels()[1];
    press(search_input(), { key: "ArrowDown" });

    const selected = document.querySelector(
      '[role="option"][aria-selected="true"]',
    );
    expect(
      selected?.querySelector(".SettingsView__label")?.textContent.trim(),
    ).toBe(second);
  });

  it("ties the search input to the list and to the selected result", () => {
    render_view();
    const input = search_input();
    expect(input.getAttribute("role")).toBe("combobox");
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.hasAttribute("aria-activedescendant")).toBe(false);

    type_query("autosave");
    press(input, { key: "ArrowDown" });

    expect(input.getAttribute("aria-expanded")).toBe("true");
    const list = document.getElementById(
      input.getAttribute("aria-controls") ?? "",
    );
    expect(list?.getAttribute("role")).toBe("listbox");
    expect(list?.getAttribute("aria-label")).toBe("Search results");
    const option = document.getElementById(
      input.getAttribute("aria-activedescendant") ?? "",
    );
    expect(option).toBe(
      document.querySelector('[role="option"][aria-selected="true"]'),
    );
    expect(option).toBe(document.querySelectorAll('[role="option"]')[1]);
    expect(option?.tabIndex).toBe(-1);
  });

  it("ignores Enter during IME composition", () => {
    const on_category_change = vi.fn();
    render_view({ on_category_change });

    type_query("autosave");
    press(search_input(), { key: "Enter", isComposing: true });

    expect(on_category_change).not.toHaveBeenCalled();
  });

  it("opens a result on click", () => {
    const on_category_change = vi.fn();
    render_view({ on_category_change });

    type_query("shell path");
    document.querySelector<HTMLElement>('[role="option"]')?.click();
    flushSync();

    expect(on_category_change).toHaveBeenCalledWith("terminal");
  });

  it("keeps the visited group mounted while searching", () => {
    render_view({ active_category: "terminal" });
    const field = document.querySelector<HTMLInputElement>(
      '[data-setting-id="terminal_shell_path"] input',
    );

    type_query("autosave");

    expect(field?.isConnected).toBe(true);
    expect(field?.closest("[hidden]")).not.toBeNull();
  });

  it("focuses the search box on Cmd/Ctrl+F", () => {
    render_view();
    const content = document.querySelector(".SettingsView");
    if (!content) throw new Error("Settings view did not render");
    search_input().blur();

    press(content, { key: "f", ctrlKey: true });

    expect(document.activeElement).toBe(search_input());
  });
});

describe("settings view Escape", () => {
  it("clears a search and never closes the view", () => {
    const on_cancel = vi.fn();
    render_view({ on_cancel });

    type_query("autosave");
    press(search_input(), { key: "Escape" });

    expect(search_input().value).toBe("");
    expect(result_labels()).toEqual([]);

    press(search_input(), { key: "Escape" });

    expect(on_cancel).not.toHaveBeenCalled();
    expect(document.querySelector(".SettingsView")).not.toBeNull();
  });
});

describe("settings view save bar", () => {
  it("keeps Save and Cancel outside the scrolling settings list", () => {
    render_view({ active_category: "terminal" });

    const footer = document.querySelector(".SettingsView__footer");
    const content = document.querySelector(".SettingsView__content");
    expect(footer).not.toBeNull();
    expect(content?.contains(footer)).toBe(false);
    expect(footer?.textContent).toContain("Cancel");
  });

  it("asks the host to close the tab on Cancel", () => {
    const on_cancel = vi.fn();
    render_view({ on_cancel });

    const cancel = [
      ...document.querySelectorAll<HTMLButtonElement>(
        ".SettingsView__footer button",
      ),
    ].find((button) => button.textContent.trim() === "Cancel");
    cancel?.click();

    expect(on_cancel).toHaveBeenCalledTimes(1);
  });
});

describe("settings view opened at a setting", () => {
  it("highlights the requested row in its group", async () => {
    const on_category_change = vi.fn();
    const on_focus_setting_consumed = vi.fn();
    render_view({
      active_category: "general",
      focus_setting_id: "autosave_delay_ms",
      on_category_change,
      on_focus_setting_consumed,
    });
    await Promise.resolve();
    flushSync();

    expect(on_category_change).toHaveBeenCalledWith("general");
    expect(on_focus_setting_consumed).toHaveBeenCalledTimes(1);
    const highlighted = document.querySelectorAll(
      ".SettingsView__entry--highlighted",
    );
    expect(highlighted).toHaveLength(1);
    expect((highlighted[0] as HTMLElement).dataset.settingId).toBe(
      "autosave_delay_ms",
    );
  });

  it("highlights nothing when opened plainly", () => {
    render_view();

    expect(
      document.querySelector(".SettingsView__entry--highlighted"),
    ).toBeNull();
  });
});

describe("settings view primary action", () => {
  it("saves on Enter in a single-line field when there are changes", () => {
    const on_save = vi.fn();
    render_view({
      active_category: "terminal",
      has_unsaved_changes: true,
      on_save,
    });
    const field = document.querySelector<HTMLInputElement>(
      '[data-setting-id="terminal_shell_path"] input',
    );
    if (!field) throw new Error("Shell Path field did not render");

    press(field, { key: "Enter" });

    expect(on_save).toHaveBeenCalledTimes(1);
  });

  it("leaves plain Enter to a bespoke editor and saves on Cmd/Ctrl+Enter there", () => {
    const on_save = vi.fn();
    render_view({
      active_category: "git",
      has_unsaved_changes: true,
      on_save,
    });
    const field = document.querySelector<HTMLInputElement>(
      '[data-setting-id="git_remote_url"] input',
    );
    if (!field) throw new Error("Remote URL field did not render");

    press(field, { key: "Enter" });
    expect(on_save).not.toHaveBeenCalled();

    press(field, { key: "Enter", ctrlKey: true });
    expect(on_save).toHaveBeenCalledTimes(1);
  });

  it("does not save on Enter when nothing changed", () => {
    const on_save = vi.fn();
    render_view({ active_category: "terminal", on_save });
    const field = document.querySelector<HTMLInputElement>(
      '[data-setting-id="terminal_shell_path"] input',
    );
    if (!field) throw new Error("Shell Path field did not render");

    press(field, { key: "Enter" });

    expect(on_save).not.toHaveBeenCalled();
  });
});
