/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRawSnippet } from "svelte";
import SettingsGroupView from "$lib/features/settings/ui/settings_group_view.svelte";
import {
  DEFAULT_EDITOR_SETTINGS,
  type EditorSettings,
} from "$lib/shared/types/editor_settings";
import {
  SETTINGS_GROUPS,
  find_settings_group,
} from "$lib/features/settings/domain/settings_catalog";
import type {
  SettingEntry,
  SettingsGroup,
  SettingsSlotId,
} from "$lib/features/settings/domain/settings_schema";
import { flushSync, mount, unmount } from "../../helpers/svelte_client_runtime";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

const cleanups: (() => void)[] = [];

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
});

const slot_content = createRawSnippet<[SettingEntry, SettingsSlotId]>(
  (_setting, slot_id) => ({
    render: () => `<div data-test-slot="${slot_id()}"></div>`,
  }),
);

function render_group(
  group: SettingsGroup,
  settings: EditorSettings = DEFAULT_EDITOR_SETTINGS,
  highlighted_id: string | null = null,
) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const on_update = vi.fn();
  const app = mount(SettingsGroupView, {
    target,
    props: { group, settings, highlighted_id, on_update, slot_content },
  });
  flushSync();
  cleanups.push(() => {
    void unmount(app);
    target.remove();
  });
  return { target, on_update };
}

function entry_element(target: HTMLElement, id: string): HTMLElement {
  const element = target.querySelector<HTMLElement>(
    `[data-setting-id="${id}"]`,
  );
  if (!element) throw new Error(`Setting ${id} did not render`);
  return element;
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  flushSync();
  vi.unstubAllGlobals();
});

describe("settings group view renders the catalog", () => {
  it.each(SETTINGS_GROUPS.map((group) => [group.label, group] as const))(
    "%s renders every catalog entry once, under its section",
    (_label, group) => {
      const { target } = render_group(group);

      const rendered = [
        ...target.querySelectorAll<HTMLElement>("[data-setting-id]"),
      ].map((element) => element.dataset.settingId);
      expect(rendered.sort()).toEqual(
        group.entries.map((entry) => entry.id).sort(),
      );

      const headings = [...target.querySelectorAll("h3")].map((heading) =>
        heading.textContent.trim(),
      );
      expect(headings).toEqual([...group.sections]);
    },
  );

  it.each(SETTINGS_GROUPS.map((group) => [group.label, group] as const))(
    "%s shows a label and description on every generated row",
    (_label, group) => {
      const { target } = render_group(group);

      for (const entry of group.entries) {
        const element = entry_element(target, entry.id);
        if (entry.control.kind === "slot") {
          expect(
            element.querySelector(`[data-test-slot="${entry.control.slot}"]`),
          ).not.toBeNull();
          continue;
        }
        expect(element.textContent).toContain(entry.label);
        expect(element.textContent).toContain(entry.description);
      }
    },
  );
});

describe("settings rows", () => {
  it("marks a per-vault setting and leaves a global one unmarked", () => {
    const { target } = render_group(find_settings_group("general"));

    expect(
      entry_element(target, "max_open_tabs").querySelector(
        ".SettingsDialog__scope",
      )?.textContent,
    ).toBe("Vault");
    expect(
      entry_element(target, "autosave_enabled").querySelector(
        ".SettingsDialog__scope",
      ),
    ).toBeNull();
  });

  it("keeps a conditional row visible, disabled, with the reason", () => {
    const { target } = render_group(find_settings_group("general"), {
      ...DEFAULT_EDITOR_SETTINGS,
      autosave_enabled: false,
    });

    const row = entry_element(target, "autosave_delay_ms");
    expect(row.querySelector(".SettingsDialog__hint")?.textContent).toMatch(
      /Turn on Autosave/,
    );
    expect(
      row.querySelector<HTMLButtonElement>(".SettingsDialog__reset")?.disabled,
    ).toBe(true);
  });

  it("writes a typed value through on_update when a text field changes", () => {
    const { target, on_update } = render_group(find_settings_group("terminal"));

    const input = entry_element(target, "terminal_shell_path").querySelector(
      "input",
    );
    if (!input) throw new Error("Shell Path has no input");
    input.value = "/bin/fish";
    input.dispatchEvent(new Event("input", { bubbles: true }));

    expect(on_update).toHaveBeenCalledWith("terminal_shell_path", "/bin/fish");
  });

  it("resets a changed setting to its default", () => {
    const { target, on_update } = render_group(find_settings_group("general"), {
      ...DEFAULT_EDITOR_SETTINGS,
      autosave_delay_ms: 5000,
    });

    const reset = entry_element(
      target,
      "autosave_delay_ms",
    ).querySelector<HTMLButtonElement>(".SettingsDialog__reset");
    expect(reset?.disabled).toBe(false);
    reset?.click();

    expect(on_update).toHaveBeenCalledWith(
      "autosave_delay_ms",
      DEFAULT_EDITOR_SETTINGS.autosave_delay_ms,
    );
  });

  it("highlights only the requested row", () => {
    const { target } = render_group(
      find_settings_group("general"),
      DEFAULT_EDITOR_SETTINGS,
      "autosave_enabled",
    );

    const highlighted = target.querySelectorAll(
      ".SettingsDialog__entry--highlighted",
    );
    expect(highlighted).toHaveLength(1);
    expect((highlighted[0] as HTMLElement).dataset.settingId).toBe(
      "autosave_enabled",
    );
  });
});
