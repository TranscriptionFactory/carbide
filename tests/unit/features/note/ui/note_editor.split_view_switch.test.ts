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

const FILES = {
  "u1.md": "first text\n",
  "u2.md": "second text\n",
  "u3.md": "third text\n",
};

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function workspace_on(...paths: string[]): Promise<NoteWorkspace> {
  workspace = await open_note_workspace(FILES);
  for (const path of paths) await workspace.open(path);
  return workspace;
}

async function split_on(...paths: string[]): Promise<NoteWorkspace> {
  const ws = await workspace_on(...paths);
  await ws.split();
  return ws;
}

function tab_id(ws: NoteWorkspace, path: string): string {
  const tab = ws.stores.tab.tabs.find(
    (entry) => entry.kind === "note" && entry.note_path === path,
  );
  if (!tab) throw new Error(`${path} has no tab`);
  return tab.id;
}

async function expect_panes(ws: NoteWorkspace, path: string, text: string) {
  await ws.settle();
  const tab = ws.stores.tab.active_tab;
  expect(tab?.kind === "note" && tab.note_path).toBe(path);
  expect(ws.stores.editor.open_note?.meta.path).toBe(path);
  await vi.waitFor(() => {
    expect(ws.visual_text()).toBe(text);
    expect(ws.source_text()).toBe(`${text}\n`);
  });
}

async function type_and_save(ws: NoteWorkspace, text: string) {
  ws.type_in_visual_pane(text);
  await vi.waitFor(() => {
    expect(ws.source_text()).toContain(text);
  });
  await ws.run(ACTION_IDS.note_request_save);
}

const SWITCHES: [string, (ws: NoteWorkspace) => Promise<void>][] = [
  ["the tree", (ws) => ws.open("u2.md")],
  [
    "the omnibar",
    async (ws) => {
      const note = ws.stores.notes.notes.find((n) => n.path === "u2.md");
      await ws.run(ACTION_IDS.omnibar_confirm_item, {
        kind: "note",
        note,
        score: 1,
      });
    },
  ],
  [
    "a wiki link",
    (ws) =>
      ws.run(ACTION_IDS.note_open_wiki_link, {
        raw_path: "u2.md",
        base_note_path: "u1.md",
        source: "markdown",
      }),
  ],
];

describe("a switch to a note without a tab in split view", () => {
  it.each(SWITCHES)(
    "shows and saves the new note through %s",
    async (_, open_u2) => {
      const ws = await split_on("u1.md");

      await open_u2(ws);
      await expect_panes(ws, "u2.md", "second text");
      await type_and_save(ws, "LEAK ");

      expect(await ws.read("u1.md")).toBe("first text\n");
      expect(await ws.read("u2.md")).toBe("LEAK second text\n");
    },
  );
});

describe("a switch between open tabs in split view", () => {
  it("shows the note of the tab, in the two directions", async () => {
    const ws = await split_on("u1.md", "u2.md");

    await ws.run(ACTION_IDS.tab_activate, tab_id(ws, "u1.md"));
    await expect_panes(ws, "u1.md", "first text");
    await ws.run(ACTION_IDS.tab_activate, tab_id(ws, "u2.md"));
    await expect_panes(ws, "u2.md", "second text");
  });

  it("follows back and forward", async () => {
    const ws = await split_on("u1.md", "u2.md");

    await ws.run(ACTION_IDS.navigation_back);
    await expect_panes(ws, "u1.md", "first text");
    await ws.run(ACTION_IDS.navigation_forward);
    await expect_panes(ws, "u2.md", "second text");
  });

  it("shows the next note when the active tab closes", async () => {
    const ws = await split_on("u1.md", "u2.md");

    await ws.run(ACTION_IDS.tab_close, tab_id(ws, "u2.md"));

    await expect_panes(ws, "u1.md", "first text");
  });

  it("keeps an unsaved edit with its own note", async () => {
    const ws = await split_on("u1.md", "u2.md");
    ws.type_in_source_pane("DRAFT ");

    await ws.run(ACTION_IDS.tab_activate, tab_id(ws, "u1.md"));
    await expect_panes(ws, "u1.md", "first text");
    await ws.run(ACTION_IDS.tab_activate, tab_id(ws, "u2.md"));

    await expect_panes(ws, "u2.md", "DRAFT second text");
    expect(await ws.read("u1.md")).toBe("first text\n");
  });

  it("keeps text typed in the visual pane right before the switch", async () => {
    const ws = await split_on("u1.md", "u2.md");
    ws.type_in_visual_pane("DRAFT ");

    await ws.run(ACTION_IDS.tab_activate, tab_id(ws, "u1.md"));
    await expect_panes(ws, "u1.md", "first text");
    await ws.run(ACTION_IDS.tab_activate, tab_id(ws, "u2.md"));

    await expect_panes(ws, "u2.md", "DRAFT second text");
  });

  it("does not give the next note the source cursor of the last one", async () => {
    const ws = await split_on("u1.md");
    ws.place_source_cursor(5);

    await ws.open("u2.md");
    await expect_panes(ws, "u2.md", "second text");

    expect(ws.stores.editor.cursor_offset).toBe(0);
  });
});

describe("a switch in split view to something other than a saved note", () => {
  it("shows a new note", async () => {
    const ws = await split_on("u1.md");

    await ws.run(ACTION_IDS.note_create);
    await ws.settle();

    const created = ws.stores.editor.open_note;
    expect(created?.meta.path).toMatch(/^draft:/);
    expect(ws.visual_text()).not.toContain("first text");
    await vi.waitFor(() => {
      expect(ws.source_text()).toBe(created?.markdown);
    });
  });

  it("shows the right note after a document tab", async () => {
    const ws = await split_on("u1.md");

    await ws.run(ACTION_IDS.document_open, { file_path: "data.txt" });
    await ws.settle();
    expect(ws.stores.tab.active_tab?.kind).toBe("document");
    await ws.open("u2.md");
    await expect_panes(ws, "u2.md", "second text");
    await ws.run(ACTION_IDS.tab_activate, tab_id(ws, "u1.md"));
    await expect_panes(ws, "u1.md", "first text");
  });
});

const MODES: [string, string][] = [
  ["split view", ACTION_IDS.editor_toggle_split_view],
  ["source mode", ACTION_IDS.editor_toggle_mode],
];

describe.each(MODES)("the open note in %s", (_, enter_mode) => {
  async function in_mode(...paths: string[]): Promise<NoteWorkspace> {
    const ws = await workspace_on(...paths);
    await ws.run(enter_mode);
    await ws.source_ready();
    return ws;
  }

  it("is gone after its last tab closes", async () => {
    const ws = await in_mode("u1.md");

    await ws.run(ACTION_IDS.tab_close, tab_id(ws, "u1.md"));
    await ws.settle();

    expect(ws.stores.editor.open_note).toBeNull();
  });

  it("is gone after its file is deleted", async () => {
    const ws = await in_mode("u1.md");
    const note = ws.stores.editor.open_note;
    if (!note) throw new Error("no open note");

    await ws.app.services.note.delete_note(note.meta);
    await ws.settle();

    expect(ws.stores.editor.open_note).toBeNull();
  });

  it("keeps its new path after a rename", async () => {
    const ws = await in_mode("u1.md");
    const note = ws.stores.editor.open_note;
    if (!note) throw new Error("no open note");

    await ws.app.services.note.rename_note(
      note.meta,
      as_note_path("renamed.md"),
      false,
    );
    await ws.settle();

    expect(ws.stores.editor.open_note?.meta.path).toBe("renamed.md");
  });

  it("does not follow the user into another vault", async () => {
    const ws = await in_mode("u1.md");
    vi.spyOn(ws.app.services.tab, "load_tabs").mockResolvedValue(null);

    await ws.run(ACTION_IDS.vault_select, "test_vault_002");
    await ws.settle();

    expect(ws.stores.vault.vault?.id).toBe("test_vault_002");
    expect(ws.stores.editor.open_note).toBeNull();
  });

  it("is the note of the tab after a switch", async () => {
    const ws = await in_mode("u1.md");

    await ws.open("u2.md");
    await vi.waitFor(() => {
      expect(ws.source_text()).toBe("second text\n");
    });
    ws.type_in_source_pane("LEAK ");
    await ws.run(ACTION_IDS.note_request_save);

    expect(ws.stores.editor.open_note?.meta.path).toBe("u2.md");
    expect(await ws.read("u1.md")).toBe("first text\n");
    expect(await ws.read("u2.md")).toBe("LEAK second text\n");
  });

  it("keeps the last typed characters when the user leaves the mode at once", async () => {
    const ws = await in_mode("u1.md");
    ws.type_in_source_pane("DRAFT ");

    await ws.run(enter_mode);
    await ws.settle();

    expect(ws.stores.editor.open_note).toMatchObject({
      meta: { path: "u1.md" },
      markdown: "DRAFT first text\n",
      is_dirty: true,
    });
    await vi.waitFor(() => {
      expect(ws.visual_text()).toBe("DRAFT first text");
    });
  });

  it("keeps the last typed characters when a document tab opens at once", async () => {
    const ws = await in_mode("u1.md");
    ws.type_in_source_pane("DRAFT ");

    await ws.run(ACTION_IDS.document_open, { file_path: "data.txt" });
    await ws.settle();

    expect(ws.stores.editor.open_note).toMatchObject({
      meta: { path: "u1.md" },
      markdown: "DRAFT first text\n",
      is_dirty: true,
    });
  });
});
