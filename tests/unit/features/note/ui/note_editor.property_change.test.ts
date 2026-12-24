/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  open_note_in,
  saved_text,
  type_after,
  TYPED_PANES,
  type EditorViewMode,
} from "../../../helpers/editor_mode_harness";
import type { NoteWorkspace } from "../../../helpers/note_workspace_harness";

vi.setConfig({ testTimeout: 30_000 });

const PLAIN = "a text\n";
const WITH_STATUS = "---\nstatus: old\n---\n\na text\n";

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
});

async function open_in(mode: EditorViewMode, markdown: string) {
  workspace = await open_note_in(mode, markdown);
  return workspace;
}

describe.each(TYPED_PANES)(
  "a property change directly after typing, %s, %s pane",
  (mode, pane) => {
    it("keeps the typed text when a property is added", async () => {
      const ws = await open_in(mode, PLAIN);
      type_after(ws, pane, "a text");
      await ws.run(ACTION_IDS.metadata_add_property, "status", "new");
      expect(await saved_text(ws)).toBe(
        "---\nstatus: new\n---\na text typed\n",
      );
    });

    it("keeps the typed text when a property is changed", async () => {
      const ws = await open_in(mode, WITH_STATUS);
      type_after(ws, pane, "a text");
      await ws.run(ACTION_IDS.metadata_update_property, "status", "new");
      expect(await saved_text(ws)).toBe(
        "---\nstatus: new\n---\n\na text typed\n",
      );
    });

    it("keeps the typed text when a property is removed", async () => {
      const ws = await open_in(mode, WITH_STATUS);
      type_after(ws, pane, "a text");
      await ws.run(ACTION_IDS.metadata_delete_property, "status");
      const saved = await saved_text(ws);
      expect(saved).toContain("a text typed");
      expect(saved).not.toContain("status");
    });
  },
);
