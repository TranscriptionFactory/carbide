import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { expect, vi } from "vitest";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "./note_workspace_harness";

const LONG_NOTE = "intro\n\n# Alpha\n\nalpha text\n\n# Beta\n\nbeta text\n";

export async function open_side_by_side(
  side_path: string,
): Promise<NoteWorkspace> {
  const ws = await open_note_workspace({
    "a.md": "a text\n",
    "b.md": "b text\n",
    "c.md": "c text\n",
    "long.md": LONG_NOTE,
  });
  await ws.open("a.md");
  await ws.show_side_pane();
  await ws.run(ACTION_IDS.tab_open_to_side, side_path);
  await expect_side(ws, side_path);
  return ws;
}

export async function expect_side(ws: NoteWorkspace, path: string) {
  await vi.waitFor(() => {
    expect(ws.app.secondary_editor_manager.get_open_note()?.meta.path).toBe(
      path,
    );
  });
  await ws.side_view();
  await ws.settle();
}

export async function type_in_side(ws: NoteWorkspace, text: string) {
  const view = await ws.side_view();
  view.dispatch(view.state.tr.insertText(text, 1));
}
