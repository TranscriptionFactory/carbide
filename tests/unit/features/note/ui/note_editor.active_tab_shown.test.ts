/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { sync_changed_notes } from "$lib/features/assistant/application/note_sync_actions";
import { toast } from "$lib/shared/ui/toast";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import { deferred, guard_note_disk } from "../../../helpers/guarded_note_disk";
import { connect_watcher } from "../../../helpers/note_watcher_events";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";

vi.setConfig({ testTimeout: 30_000 });

const FILES = {
  "a.md": "a text\n",
  "b.md": "b text\n",
  "c.md": "c text\n",
};

let workspace: NoteWorkspace | null = null;

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.spyOn(toast, "error");
});

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function workspace_on(...paths: string[]) {
  const ws = await open_note_workspace(FILES);
  workspace = ws;
  const watcher = await connect_watcher(ws);
  const disk = guard_note_disk(ws, FILES);
  for (const path of paths) await ws.open(path);
  return { ws, watcher, disk };
}

function find_tab(ws: NoteWorkspace, path: string) {
  const tab = ws.stores.tab.find_tab_in_pane("primary", as_note_path(path));
  if (!tab) throw new Error(`${path} has no tab`);
  return tab;
}

function click_tab(ws: NoteWorkspace, path: string) {
  return ws.run(ACTION_IDS.tab_activate, find_tab(ws, path).id);
}

async function expect_shown(ws: NoteWorkspace, path: string, text: string) {
  await ws.settle();
  const tab = ws.stores.tab.active_tab;
  expect(tab?.kind === "note" && tab.note_path).toBe(path);
  expect(ws.stores.editor.open_note?.meta.path).toBe(path);
  expect(ws.visual_text()).toContain(text);
}

function hold_read(ws: NoteWorkspace, path: string) {
  const read = ws.ports.notes.read_note;
  const { release, released } = deferred();
  const started = deferred();
  ws.ports.notes.read_note = async (vault_id, note_id) => {
    if (note_id !== as_note_path(path)) return read(vault_id, note_id);
    const doc = read(vault_id, note_id);
    doc.catch(() => undefined);
    started.release();
    await released;
    return doc;
  };
  return { release, started: started.released };
}

function reload(ws: NoteWorkspace, path: string) {
  return ws.app.services.note.open_note(path, false, { force_reload: true });
}

describe("after the file of the open note is removed", () => {
  it("shows the note of the next tab", async () => {
    const { ws, watcher, disk } = await workspace_on("a.md", "b.md");
    disk.remove_from_outside("b.md");

    watcher.report_delete("b.md");

    await expect_shown(ws, "a.md", "a text");
    ws.type_in_visual_pane("next ");
    await ws.run(ACTION_IDS.note_request_save);
    expect(disk.text("a.md")).toBe("next a text\n");
  });

  it("shows the unsaved text of the next tab", async () => {
    const { ws, watcher } = await workspace_on("a.md");
    ws.type_in_visual_pane("UNSAVED ");
    await ws.settle();
    await ws.open("b.md");

    watcher.report_delete("b.md");

    await expect_shown(ws, "a.md", "UNSAVED a text");
    expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
  });

  it("shows no note when no tab is left", async () => {
    const { ws, watcher } = await workspace_on("b.md");

    watcher.report_delete("b.md");
    await ws.settle();

    expect(ws.stores.tab.has_tabs).toBe(false);
    expect(ws.stores.editor.open_note).toBeNull();
  });

  it("shows the unsaved side note that becomes the main note", async () => {
    const { ws, watcher } = await workspace_on("b.md");
    await ws.show_side_pane();
    await ws.run(ACTION_IDS.tab_open_to_side, "a.md");
    await ws.settle();
    const view = await ws.side_view();
    view.dispatch(view.state.tr.insertText("SIDE ", 1));

    watcher.report_delete("b.md");

    await expect_shown(ws, "a.md", "SIDE a text");
    expect(find_tab(ws, "a.md").is_dirty).toBe(true);
  });

  it("shows the next tab after the assistant removed the note", async () => {
    const { ws, disk } = await workspace_on("a.md", "b.md");
    disk.remove_from_outside("b.md");

    await sync_changed_notes(ws.app, ["b.md"]);

    await expect_shown(ws, "a.md", "a text");
  });
});

describe("a reload of the shown note while another tab opens", () => {
  it("does not stop the open", async () => {
    const { ws } = await workspace_on("b.md", "a.md");
    const b_file = hold_read(ws, "b.md");
    const slow = click_tab(ws, "b.md");
    await b_file.started;

    await reload(ws, "a.md");
    b_file.release();
    await slow;

    await expect_shown(ws, "b.md", "b text");
  });

  it("does not replace the note that opened during the reload", async () => {
    const { ws } = await workspace_on("b.md", "a.md");
    const a_file = hold_read(ws, "a.md");
    const reloading = reload(ws, "a.md");
    await a_file.started;

    await click_tab(ws, "b.md");
    a_file.release();
    await reloading;

    await expect_shown(ws, "b.md", "b text");
  });

  it("does not put the note of a background tab in the editor", async () => {
    const { ws } = await workspace_on("b.md", "a.md");

    await reload(ws, "b.md");

    await expect_shown(ws, "a.md", "a text");
  });
});

describe("a reload of the shown note", () => {
  it("opens no note after its tab closes", async () => {
    const { ws } = await workspace_on("a.md");
    const file = hold_read(ws, "a.md");
    const reloading = reload(ws, "a.md");
    await file.started;
    await ws.run(ACTION_IDS.tab_close, find_tab(ws, "a.md").id);
    file.release();
    await reloading;

    expect(ws.stores.editor.open_note).toBeNull();
  });

  it("opens no note of a vault that closed", async () => {
    const { ws } = await workspace_on("a.md");
    const file = hold_read(ws, "a.md");
    const reloading = reload(ws, "a.md");
    await file.started;
    ws.stores.tab.reset();
    ws.stores.editor.clear_open_note();
    ws.stores.vault.clear();
    file.release();
    await reloading;

    expect(ws.stores.editor.open_note).toBeNull();
  });

  it("continues when a background note reloads", async () => {
    const { ws, disk } = await workspace_on("b.md", "a.md");
    disk.write_from_outside("a.md", "new text\n");
    const file = hold_read(ws, "a.md");
    const reloading = reload(ws, "a.md");
    await file.started;
    await reload(ws, "b.md");
    file.release();
    await reloading;

    await expect_shown(ws, "a.md", "new text");
  });

  it("shows the text of the file", async () => {
    const { ws, disk } = await workspace_on("a.md");
    disk.write_from_outside("a.md", "new text\n");

    await reload(ws, "a.md");

    await expect_shown(ws, "a.md", "new text");
  });

  it("takes the last of two reloads", async () => {
    const { ws, disk } = await workspace_on("a.md");
    disk.write_from_outside("a.md", "first text\n");
    const first_read = hold_read(ws, "a.md");
    const first = reload(ws, "a.md");
    await first_read.started;
    ws.ports.notes.read_note = (vault_id, path) =>
      Promise.resolve({
        markdown: as_markdown_text("second text\n"),
        meta: {
          ...find_meta(ws, path),
          mtime_ms: 9_999,
        },
      });

    await reload(ws, "a.md");
    first_read.release();
    await first;

    await expect_shown(ws, "a.md", "second text");
  });

  it("keeps the text typed while the file is read", async () => {
    const { ws, disk } = await workspace_on("a.md");
    disk.write_from_outside("a.md", "new text\n");
    const file = hold_read(ws, "a.md");
    const reloading = reload(ws, "a.md");
    await file.started;
    ws.type_in_visual_pane("TYPED ");
    file.release();
    await reloading;

    await expect_shown(ws, "a.md", "TYPED a text");
    expect(ws.stores.tab.has_conflict(as_note_path("a.md"))).toBe(true);
    expect(disk.text("a.md")).toBe("new text\n");
  });

  it("replaces unsaved text that the user gives up", async () => {
    const { ws } = await workspace_on("a.md");
    ws.type_in_visual_pane("GIVEN UP ");
    await ws.settle();

    await reload(ws, "a.md");
    await ws.settle();

    expect(ws.visual_text()).not.toContain("GIVEN UP");
    expect(ws.stores.editor.open_note?.is_dirty).toBe(false);
  });
});

function find_meta(ws: NoteWorkspace, path: string) {
  const meta = ws.stores.notes.notes.find((note) => note.path === path);
  if (!meta) throw new Error(`${path} is not in the note list`);
  return meta;
}

describe("a read of the next note that fails", () => {
  it.each([
    ["with autosave off", false],
    ["with autosave on", true],
  ])(
    "keeps the text typed in the first note, %s",
    async (_name, autosave_enabled) => {
      const { ws, disk } = await workspace_on("b.md", "a.md");
      ws.stores.ui.set_editor_settings({
        ...ws.stores.ui.editor_settings,
        autosave_enabled,
      });
      disk.remove_from_outside("b.md");
      const file = hold_read(ws, "b.md");
      const left = click_tab(ws, "b.md");
      await file.started;
      ws.type_in_visual_pane("LATE ");
      file.release();
      await left;
      await ws.settle();

      expect(find_tab(ws, "a.md").is_dirty).toBe(true);
      await click_tab(ws, "a.md");
      await expect_shown(ws, "a.md", "LATE a text");
    },
  );
});

describe("a restored tab whose file cannot be opened", () => {
  it("tells the user", async () => {
    const { ws } = await workspace_on();
    const vault = ws.stores.vault.vault;
    if (!vault) throw new Error("no vault");
    ws.ports.notes.read_note = () =>
      Promise.reject(new Error("The file is not a text file"));
    const saved_tabs = {
      tabs: [{ kind: "note", note_path: "b.md", is_pinned: false }],
      active_tab_path: "b.md",
    };
    vi.spyOn(ws.app.services.vault, "change_vault_by_id").mockImplementation(
      async () => {
        await ws.ports.vault_settings.set_local_setting(
          vault.id,
          "open_tabs",
          saved_tabs,
        );
        return {
          status: "opened",
          editor_settings: ws.stores.ui.editor_settings,
          opened_from_vault_switch: true,
          root_total_count: 0,
        };
      },
    );

    await ws.run(ACTION_IDS.vault_select, "other_vault");
    await ws.settle();

    expect(find_tab(ws, "b.md").title).toBe("b");
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't open b",
      expect.objectContaining({ description: "The file is not a text file" }),
    );
  });
});
