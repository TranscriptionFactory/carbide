/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  open_note_in,
  wait_for_sync,
} from "../../../helpers/editor_mode_harness";
import type { NoteWorkspace } from "../../../helpers/note_workspace_harness";

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
});

it.each([
  ["a link", "Link [[b]] here."],
  ["no link", "No link here."],
])("format on save keeps its style in a note with %s", async (_name, line) => {
  const unformatted = `x\n\n${line}\n\nend\n`;
  const formatted = `__bold__ text\n\n+ item\n\n${line}\n\n__end__\n`;
  const ws = await open_note_in("visual mode", unformatted);
  workspace = ws;
  const lines = unformatted.split("\n");
  ws.ports.lint.format_file = () =>
    Promise.resolve([
      {
        start_line: 1,
        start_column: 1,
        end_line: lines.length,
        end_column: 100,
        new_text: formatted,
      },
    ]);
  ws.stores.lint.set_status("running");
  ws.stores.ui.set_editor_settings({
    ...ws.stores.ui.editor_settings,
    lint_format_on_save: true,
  });
  ws.type_in_visual_pane("typed ");

  await ws.run(ACTION_IDS.note_request_save);
  await wait_for_sync();

  expect(await ws.read("a.md")).toBe(formatted);
  expect(ws.app.services.editor.get_live_markdown()).toBe(formatted);
  expect(ws.stores.editor.open_note?.is_dirty).toBe(false);
});
