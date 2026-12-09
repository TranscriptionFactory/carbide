// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import type { AppContext } from "$lib/app/di/create_app_context";
import NoteEditor from "$lib/features/note/ui/note_editor.svelte";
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
