/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
vi.mock(
  "$lib/components/ui/switch/index.js",
  async () => import("../../../helpers/ui_stubs/switch"),
);

import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import type { AppContext } from "$lib/app/di/create_app_context";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import {
  SETTINGS_TAB_ID,
  SETTINGS_TAB_TITLE,
} from "$lib/features/tab/domain/settings_tab";
import NoteEditor from "$lib/features/note/ui/note_editor.svelte";
import { render_with_app_context } from "../../../helpers/render_with_app_context";

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function render(open_note: OpenNoteState | null = null) {
  const stores = create_app_stores();
  stores.tab.open_settings_tab(SETTINGS_TAB_ID, SETTINGS_TAB_TITLE);
  if (open_note) stores.editor.open_note = open_note;
  const execute = vi.fn().mockResolvedValue(undefined);
  const view = render_with_app_context(NoteEditor, {
    app_context: {
      stores,
      action_registry: { execute } as unknown as AppContext["action_registry"],
      services: { editor: { update_visual_editor_ambient_anchors: vi.fn() } },
      ports: {
        markdown_lsp: { lsp_config_status: vi.fn().mockResolvedValue(null) },
        storage: { get_storage_stats: vi.fn().mockResolvedValue(null) },
        assistant_permissions: {},
      },
    } as unknown as Partial<AppContext>,
    props: {},
  });
  return { ...view, execute };
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
});

afterEach(() => {
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("note_editor routing for the Settings tab", () => {
  it("renders the settings view instead of a previously open note", () => {
    const view = render({
      meta: { path: "docs/alpha.md", id: "docs/alpha.md" },
      markdown: "# a previously open note",
    } as unknown as OpenNoteState);

    expect(view.target.querySelector(".SettingsView")).not.toBeNull();
    expect(view.target.querySelector(".NoteEditor__content")).toBeNull();
    expect(view.target.textContent).not.toContain("a previously open note");
    view.cleanup();
  });

  it("asks for the settings draft on mount so a restored tab loads one", () => {
    const view = render();

    expect(view.execute).toHaveBeenCalledWith(ACTION_IDS.settings_open);
    view.cleanup();
  });
});
