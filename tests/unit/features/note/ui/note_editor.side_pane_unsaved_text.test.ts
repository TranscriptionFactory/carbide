/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { NoteWorkspace } from "../../../helpers/note_workspace_harness";
import {
  expect_side,
  open_side_by_side,
  type_in_side,
} from "../../../helpers/side_pane_harness";

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
});

async function side_by_side(side_path: string) {
  workspace = await open_side_by_side(side_path);
  return workspace;
}

it("keeps the last typed text of a side note at a switch and back", async () => {
  const ws = await side_by_side("b.md");
  await type_in_side(ws, "SIDE ");
  await ws.run(ACTION_IDS.note_open, "c.md");
  await expect_side(ws, "c.md");

  await ws.run(ACTION_IDS.note_open, "b.md");

  await expect_side(ws, "b.md");
  expect((await ws.side_view()).state.doc.textContent).toContain("SIDE b text");
});

it("keeps the typed text of the two panes when a link is inserted", async () => {
  const ws = await side_by_side("b.md");
  await type_in_side(ws, "SIDE ");
  ws.stores.tab.set_active_pane("primary");
  ws.type_in_visual_pane("MAIN ");
  await ws.run(ACTION_IDS.links_insert_suggested_link, "Other");
  await ws.settle();

  const main_text = ws.app.services.editor.get_live_markdown();
  expect(main_text).toContain("MAIN");
  expect(main_text).toContain("[[Other]]");
  expect(main_text).toContain("a text");
  expect(ws.app.secondary_editor_manager.get_editor()?.get_markdown()).toBe(
    "SIDE b text\n",
  );
});
