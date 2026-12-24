// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import type { AppContext } from "$lib/app/di/create_app_context";
import { DEFAULT_HOTKEYS } from "$lib/features/hotkey";
import NoteEditor from "$lib/features/note/ui/note_editor.svelte";
import { create_test_note } from "../../../helpers/test_fixtures";
import { render_with_app_context } from "../../../helpers/render_with_app_context";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

it("offers both formats by name before the first tab is opened", () => {
  const registry = new ActionRegistry();
  const execute = vi.spyOn(registry, "execute").mockResolvedValue();
  const view = render_with_app_context(NoteEditor, {
    app_context: {
      stores: create_app_stores(),
      action_registry: registry,
      services: {
        editor: { update_visual_editor_ambient_anchors: vi.fn() },
      } as unknown as AppContext["services"],
    },
  });
  try {
    for (const [label, id] of [
      ["New Board", ACTION_IDS.canvas_create_board],
      ["New Drawing", ACTION_IDS.canvas_create],
    ]) {
      const button = [...view.target.querySelectorAll("button")].find(
        (el) => el.textContent?.trim() === label,
      );
      expect(button).toBeDefined();
      button?.click();
      expect(execute).toHaveBeenLastCalledWith(id);
    }
  } finally {
    view.cleanup();
  }
});

let cleanup = () => {};
afterEach(() => {
  cleanup();
  cleanup = () => {};
});

function render_empty_workspace(recent_count: number) {
  const stores = create_app_stores();
  stores.notes.set_recent_notes(
    Array.from({ length: recent_count }, (_, index) =>
      create_test_note(`work/note-${String(index)}`, `Note ${String(index)}`),
    ),
  );
  stores.ui.set_hotkeys_config({ bindings: DEFAULT_HOTKEYS });
  const registry = new ActionRegistry();
  const execute = vi.spyOn(registry, "execute").mockResolvedValue();
  const view = render_with_app_context(NoteEditor, {
    app_context: {
      stores,
      action_registry: registry,
      services: {
        editor: { update_visual_editor_ambient_anchors: vi.fn() },
      } as unknown as AppContext["services"],
    },
  });
  cleanup = () => {
    view.cleanup();
  };
  const button = (label: string) =>
    [...view.target.querySelectorAll("button")].find((el) =>
      el.textContent?.includes(label),
    );
  const recents = () =>
    [
      ...view.target.querySelectorAll<HTMLButtonElement>(
        '[data-testid="empty-recent-note"]',
      ),
    ].map((el) => el.textContent?.trim());
  return { execute, button, recents, target: view.target };
}

it.each([
  ["Open Notes", ACTION_IDS.omnibar_open, "O"],
  ["Today's Note", ACTION_IDS.daily_notes_open_today, "D"],
])("offers %s with its key", (label, action_id, key) => {
  const { execute, button } = render_empty_workspace(0);
  expect(button(label)?.querySelector("kbd:last-of-type")).not.toBeNull();
  expect(button(label)?.textContent).toContain(key);
  button(label)?.click();
  expect(execute).toHaveBeenLastCalledWith(action_id);
});

it("lists the five most recent notes and opens the chosen one", () => {
  const { execute, button, recents } = render_empty_workspace(7);
  expect(recents()).toEqual(["Note 0", "Note 1", "Note 2", "Note 3", "Note 4"]);
  button("Note 2")?.click();
  expect(execute).toHaveBeenLastCalledWith(ACTION_IDS.note_open, {
    note_path: "work/note-2.md",
    cleanup_if_missing: true,
  });
});

it("shows no recent section when the vault has no recent notes", () => {
  const { recents, target } = render_empty_workspace(0);
  expect(recents()).toEqual([]);
  expect(target.textContent).not.toContain("Recent");
});
