/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";
import { as_note_path } from "$lib/shared/types/ids";
vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function workspace_on(...paths: string[]): Promise<NoteWorkspace> {
  workspace = await open_note_workspace({
    "u1.md": "first text\n",
    "u2.md": "second text\n",
    "u3.md": "third text\n",
  });
  for (const path of paths) await workspace.open(path);
  return workspace;
}

function tab_id(ws: NoteWorkspace, path: string): string {
  const tab = ws.stores.tab.find_tab_in_pane("primary", as_note_path(path));
  if (!tab) throw new Error(`${path} has no tab`);
  return tab.id;
}

describe("the save guard", () => {
  it("refuses to write a note that belongs to a different tab", async () => {
    const console_error = vi
      .spyOn(console, "error")
      .mockImplementation(() => undefined);
    const ws = await workspace_on("u1.md", "u2.md");
    ws.type_in_visual_pane("LEAK ");
    ws.stores.tab.activate_tab(tab_id(ws, "u1.md"));

    const result = await ws.app.services.note.save_note(null, true, "primary");

    expect(result.status).toBe("skipped");
    expect(await ws.read("u1.md")).toBe("first text\n");
    expect(await ws.read("u2.md")).toBe("second text\n");
    expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
    const refusal = "Save refused: the pane shows u1.md";
    expect(ws.stores.op.get("note.save").error).toContain(refusal);
    await vi.waitFor(() => {
      expect(console_error).toHaveBeenCalledWith(
        expect.stringContaining(refusal),
      );
    });
  });

  it("refuses to write when the editor holds a different note", async () => {
    const ws = await workspace_on("u1.md", "u2.md");
    const u2 = ws.stores.editor.open_note;
    if (!u2) throw new Error("u2 is not open");
    ws.type_in_visual_pane("LEAK ");
    ws.app.services.editor.set_active_note({
      ...u2,
      meta: {
        ...u2.meta,
        id: as_note_path("u3.md"),
        path: as_note_path("u3.md"),
      },
    });

    const result = await ws.app.services.note.save_note(null, true, "primary");

    expect(result.status).toBe("skipped");
    expect(await ws.read("u2.md")).toBe("second text\n");
    expect(await ws.read("u3.md")).toBe("third text\n");
  });

  it("writes the note of the active tab", async () => {
    const ws = await workspace_on("u1.md", "u2.md");
    ws.type_in_visual_pane("KEEP ");

    const result = await ws.app.services.note.save_note(null, true, "primary");

    expect(result.status).toBe("saved");
    expect(await ws.read("u2.md")).toBe("KEEP second text\n");
  });

  it("writes a renamed note before its tab has the new path", async () => {
    const ws = await workspace_on("u1.md", "u2.md");
    ws.app.services.editor.repath_open_note(
      as_note_path("u2.md"),
      as_note_path("renamed.md"),
    );
    ws.type_in_visual_pane("KEEP ");

    const result = await ws.app.services.note.save_note(null, true, "primary");

    expect(result.status).toBe("saved");
    expect(await ws.read("renamed.md")).toBe("KEEP second text\n");
  });

  it("does not stop a save while a document tab is active", async () => {
    const ws = await workspace_on("u1.md");
    ws.type_in_visual_pane("KEEP ");
    ws.app.services.editor.flush();
    await ws.run(ACTION_IDS.document_open, { file_path: "data.txt" });
    await ws.settle();

    const result = await ws.app.services.note.save_note(null, true, "primary");

    expect(result.status).toBe("saved");
    expect(await ws.read("u1.md")).toBe("KEEP first text\n");
  });
});
