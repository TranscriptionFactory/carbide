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
import { local_date_key } from "$lib/shared/utils/local_date";
import type { Pane } from "$lib/features/tab";

const TODAY = `${local_date_key(new Date())}.md`;
const LONG_NOTE = "intro\n\n# Alpha\n\nalpha text\n\n# Beta\n\nbeta text\n";
const UNSAVED = "UNSAVED ";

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
    "zed.md": "zed text\n",
    "clean.md": "clean text\n",
    "third.md": "third text\n",
    "long.md": LONG_NOTE,
    [TODAY]: "today text\n",
  });
  for (const path of paths) await workspace.open(path);
  return workspace;
}

function find_tab(ws: NoteWorkspace, path: string, pane: Pane = "primary") {
  const tab = ws.stores.tab.find_tab_in_pane(pane, as_note_path(path));
  if (!tab) throw new Error(`${path} has no ${pane} tab`);
  return tab;
}

function set_autosave(ws: NoteWorkspace, autosave_enabled: boolean) {
  ws.stores.ui.set_editor_settings({
    ...ws.stores.ui.editor_settings,
    autosave_enabled,
  });
}

async function unsaved_background_tab(path: string): Promise<NoteWorkspace> {
  const ws = await workspace_on(path);
  ws.type_in_visual_pane(UNSAVED);
  await ws.settle();
  await ws.open("clean.md");
  expect(find_tab(ws, path).is_dirty).toBe(true);
  return ws;
}

async function expect_open(ws: NoteWorkspace, path: string, text: string) {
  await vi.waitFor(() => {
    const tab = ws.stores.tab.active_tab;
    expect(tab?.kind === "note" && tab.note_path).toBe(path);
    expect(ws.stores.editor.open_note?.meta.path).toBe(path);
    expect(ws.visual_text()).toContain(text);
  });
  await ws.settle();
}

async function expect_unsaved_text(
  ws: NoteWorkspace,
  path: string,
  disk_text: string,
) {
  await expect_open(ws, path, `${UNSAVED}${disk_text}`);
  expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
  expect(find_tab(ws, path).is_dirty).toBe(true);
  expect(await ws.read(path)).toBe(`${disk_text}\n`);

  await ws.run(ACTION_IDS.note_request_save);
  expect(await ws.read(path)).toContain(`${UNSAVED}${disk_text}`);
}

function meta_of(ws: NoteWorkspace, path: string) {
  return ws.stores.notes.notes.find((note) => note.path === path);
}

function resolve_files_into_vault(ws: NoteWorkspace) {
  const vault = ws.stores.vault.vault;
  if (!vault) throw new Error("no vault");
  vi.spyOn(ws.app.services.vault, "resolve_file_to_vault").mockImplementation(
    (file_path) =>
      Promise.resolve({
        vault_id: vault.id,
        vault_path: vault.path,
        relative_path: file_path.slice(vault.path.length + 1),
      }),
  );
  return vault.path;
}

type Opener = [string, (ws: NoteWorkspace) => Promise<unknown>];

const OPENERS: Opener[] = [
  [
    "the tab",
    (ws) => ws.run(ACTION_IDS.tab_activate, find_tab(ws, "zed.md").id),
  ],
  [
    "a bare path: tree, backlink, graph, recent note of the start page",
    (ws) => ws.run(ACTION_IDS.note_open, "zed.md"),
  ],
  [
    "a path in a different letter case",
    (ws) => ws.run(ACTION_IDS.note_open, "ZED.md"),
  ],
  [
    "the citation picker",
    (ws) => ws.run(ACTION_IDS.note_open, { note_path: "zed.md" }),
  ],
  [
    "a chat citation",
    (ws) => ws.run(ACTION_IDS.rag_open_citation, { note_path: "zed.md" }),
  ],
  [
    "a task",
    (ws) => ws.run(ACTION_IDS.note_open, { note_path: "zed.md", line: 0 }),
  ],
  [
    "the omnibar",
    (ws) =>
      ws.run(ACTION_IDS.omnibar_confirm_item, {
        kind: "note",
        note: meta_of(ws, "zed.md"),
        score: 1,
      }),
  ],
  [
    "a recent note of the omnibar",
    (ws) =>
      ws.run(ACTION_IDS.omnibar_confirm_item, {
        kind: "recent_note",
        note: meta_of(ws, "zed.md"),
      }),
  ],
  [
    "a wiki link",
    (ws) =>
      ws.run(ACTION_IDS.note_open_wiki_link, {
        raw_path: "zed",
        base_note_path: "clean.md",
        source: "wiki",
      }),
  ],
  [
    "a markdown link",
    (ws) =>
      ws.run(ACTION_IDS.note_open_wiki_link, {
        raw_path: "zed.md",
        base_note_path: "clean.md",
        source: "markdown",
      }),
  ],
  [
    "a markdown link in a different letter case",
    (ws) =>
      ws.run(ACTION_IDS.note_open_wiki_link, {
        raw_path: "ZED.md",
        base_note_path: "clean.md",
        source: "markdown",
      }),
  ],
  ["back", (ws) => ws.run(ACTION_IDS.navigation_back)],
  [
    "forward",
    async (ws) => {
      await ws.run(ACTION_IDS.navigation_back);
      await ws.open("clean.md");
      await ws.run(ACTION_IDS.navigation_back);
      await ws.run(ACTION_IDS.navigation_forward);
      await ws.run(ACTION_IDS.navigation_back);
    },
  ],
  [
    "a file open from the operating system",
    (ws) =>
      ws.run(
        ACTION_IDS.app_handle_file_open,
        `${resolve_files_into_vault(ws)}/zed.md`,
      ),
  ],
];

describe("an open of a note whose background tab has unsaved text", () => {
  it.each(OPENERS)("shows and saves that text through %s", async (_, open) => {
    const ws = await unsaved_background_tab("zed.md");

    await open(ws);

    await expect_unsaved_text(ws, "zed.md", "zed text");
  });

  it("shows and saves that text through the note of today", async () => {
    const ws = await unsaved_background_tab(TODAY);
    ws.stores.ui.set_editor_settings({
      ...ws.stores.ui.editor_settings,
      daily_notes_folder: "",
    });

    await ws.run(ACTION_IDS.daily_notes_open_today);

    await expect_unsaved_text(ws, TODAY, "today text");
  });

  it("shows and saves that text when a closed tab of the note is reopened", async () => {
    const ws = await workspace_on("clean.md", "zed.md");
    await ws.run(ACTION_IDS.tab_close, find_tab(ws, "zed.md").id);
    await ws.open("zed.md");
    ws.type_in_visual_pane(UNSAVED);
    await ws.settle();
    await ws.open("clean.md");

    await ws.run(ACTION_IDS.tab_reopen_closed);

    await expect_unsaved_text(ws, "zed.md", "zed text");
  });

  it("opens that text in the side pane through Open to Side", async () => {
    const ws = await unsaved_background_tab("zed.md");

    await ws.run(ACTION_IDS.tab_open_to_side, "zed.md");
    await ws.settle();

    const side = find_tab(ws, "zed.md", "secondary");
    await vi.waitFor(() => {
      expect(ws.stores.tab.get_cached_note(side.id)?.markdown).toContain(
        UNSAVED,
      );
    });
    await ws.run(ACTION_IDS.tab_activate, find_tab(ws, "zed.md").id);
    await expect_unsaved_text(ws, "zed.md", "zed text");
  });

  it("keeps that text when Open to Side targets the primary pane", async () => {
    const ws = await unsaved_background_tab("zed.md");
    ws.stores.tab.open_tab(as_note_path("third.md"), "third", "secondary");

    await ws.run(ACTION_IDS.tab_open_to_side, "zed.md");

    await expect_unsaved_text(ws, "zed.md", "zed text");
  });

  it("keeps the text of the two notes over repeated switches", async () => {
    const ws = await unsaved_background_tab("zed.md");
    ws.type_in_visual_pane("OTHER ");
    await ws.settle();

    await ws.open("zed.md");
    await expect_open(ws, "zed.md", "UNSAVED zed text");
    await ws.open("clean.md");
    await expect_open(ws, "clean.md", "OTHER clean text");
    await ws.open("zed.md");

    await expect_unsaved_text(ws, "zed.md", "zed text");
    expect(find_tab(ws, "clean.md").is_dirty).toBe(true);
  });

  it("keeps the text when the file changed on disk, and the save reports the conflict", async () => {
    const ws = await unsaved_background_tab("zed.md");
    const vault_id = ws.stores.vault.vault?.id;
    if (!vault_id) throw new Error("no vault");
    const write_note = vi
      .spyOn(ws.ports.notes, "write_and_index_note")
      .mockRejectedValue(new Error("conflict:mtime_mismatch"));

    await ws.open("zed.md");
    await expect_open(ws, "zed.md", "UNSAVED zed text");
    const result = await ws.app.services.note.save_note(null, true, "primary");

    expect(write_note).toHaveBeenCalled();
    expect(result.status).toBe("conflict");
    expect(ws.stores.editor.open_note?.markdown).toContain(UNSAVED);
    expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
  });

  it("puts the note first in the recent notes and keeps the tree selection", async () => {
    const ws = await unsaved_background_tab("zed.md");
    ws.stores.ui.set_single_selected_item("zed.md");

    await ws.open("zed.md");

    expect(ws.stores.notes.recent_notes[0]?.path).toBe("zed.md");
    expect([...ws.stores.ui.selected_items]).toEqual(["zed.md"]);
  });
});

describe("an open at a place in a note whose background tab has unsaved text", () => {
  async function long_note_left_at_the_end() {
    const ws = await workspace_on("long.md");
    ws.type_in_visual_pane(UNSAVED);
    const view = ws.app.services.editor.get_editor_view();
    if (!view) throw new Error("no visual pane");
    ws.app.services.editor.set_cursor_from_markdown_offset(
      `${UNSAVED}${LONG_NOTE}`.length - 1,
    );
    await ws.settle();
    await ws.open("clean.md");
    return ws;
  }

  function text_at_cursor(ws: NoteWorkspace) {
    const view = ws.app.services.editor.get_editor_view();
    return view?.state.selection.$from.parent.textContent;
  }

  it("goes to the line", async () => {
    const ws = await long_note_left_at_the_end();

    await ws.run(ACTION_IDS.note_open, { note_path: "long.md", line: 4 });

    await expect_open(ws, "long.md", UNSAVED);
    await vi.waitFor(() => {
      expect(text_at_cursor(ws)).toBe("alpha text");
    });
  });

  it("goes to the line of a link", async () => {
    const ws = await long_note_left_at_the_end();

    await ws.run(ACTION_IDS.note_open_wiki_link, {
      raw_path: "long.md",
      base_note_path: "clean.md",
      source: "markdown",
      line: 4,
    });

    await expect_open(ws, "long.md", UNSAVED);
    await vi.waitFor(() => {
      expect(text_at_cursor(ws)).toBe("alpha text");
    });
  });

  it.each([
    [
      "note.open",
      (ws: NoteWorkspace) =>
        ws.run(ACTION_IDS.note_open, {
          note_path: "long.md",
          initial_fragment: "Alpha",
        }),
    ],
    [
      "a wiki link",
      (ws: NoteWorkspace) =>
        ws.run(ACTION_IDS.note_open_wiki_link, {
          raw_path: "long.md#Alpha",
          base_note_path: "clean.md",
          source: "wiki",
        }),
    ],
  ])("goes to the heading through %s", async (_, open) => {
    const ws = await long_note_left_at_the_end();
    const set_scroll = vi.spyOn(ws.app.services.editor, "set_scroll_fraction");
    const find_heading = vi.spyOn(
      ws.stores.outline,
      "find_heading_by_fragment",
    );

    await open(ws);

    await expect_open(ws, "long.md", UNSAVED);
    await vi.waitFor(() => {
      expect(find_heading).toHaveBeenCalledWith("Alpha");
    });
    expect(find_heading.mock.results.at(-1)?.value).toMatchObject({
      text: "Alpha",
    });
    expect(set_scroll).not.toHaveBeenCalled();
  });

  it("goes back to the last cursor when no place is given", async () => {
    const ws = await long_note_left_at_the_end();

    await ws.open("long.md");

    await vi.waitFor(() => {
      expect(text_at_cursor(ws)).toBe("beta text");
    });
  });
});

describe("a quick change of notes with autosave", () => {
  function hold_writes(ws: NoteWorkspace) {
    const write = ws.ports.notes.write_and_index_note.bind(ws.ports.notes);
    let release = () => {};
    const released = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(ws.ports.notes, "write_and_index_note").mockImplementation(
      async (...args) => {
        await released;
        return write(...args);
      },
    );
    return release;
  }

  it.each([["with"], ["without"]])(
    "keeps the typed text when the first note is opened again before the save ends, %s a tab for the second note",
    async (tab_state) => {
      const ws = await workspace_on("zed.md");
      if (tab_state === "with") {
        await ws.open("clean.md");
        await ws.open("zed.md");
      }
      set_autosave(ws, true);
      const release_writes = hold_writes(ws);
      ws.type_in_visual_pane(UNSAVED);

      const leave = ws.run(ACTION_IDS.note_open, "clean.md");
      const come_back = ws.run(ACTION_IDS.note_open, "zed.md");
      await ws.settle();
      release_writes();
      await Promise.all([leave, come_back]);
      await ws.open("zed.md");

      await expect_open(ws, "zed.md", "UNSAVED zed text");
      expect(await ws.read("zed.md")).toContain("UNSAVED zed text");
    },
  );

  it("keeps the typed text when the save fails", async () => {
    const ws = await workspace_on("zed.md");
    set_autosave(ws, true);
    const write = vi
      .spyOn(ws.ports.notes, "write_and_index_note")
      .mockRejectedValue(new Error("disk full"));
    ws.type_in_visual_pane(UNSAVED);

    await ws.open("clean.md");
    write.mockRestore();
    set_autosave(ws, false);
    await ws.open("zed.md");

    await expect_unsaved_text(ws, "zed.md", "zed text");
  });
});

describe("two opens at the same time", () => {
  it.each([["unsaved"], ["saved"]])(
    "end on the last one when the first file is slow and the last note is %s",
    async (state) => {
      const ws = await workspace_on("third.md", "clean.md", "zed.md");
      if (state === "unsaved") {
        ws.type_in_visual_pane(UNSAVED);
        await ws.settle();
      }
      const read = ws.ports.notes.read_note.bind(ws.ports.notes);
      let release = () => {};
      const released = new Promise<void>((resolve) => {
        release = resolve;
      });
      const read_note = vi
        .spyOn(ws.ports.notes, "read_note")
        .mockImplementation(async (vault_id, note_id) => {
          if (note_id === "clean.md") await released;
          return read(vault_id, note_id);
        });

      const slow = ws.run(ACTION_IDS.note_open, "clean.md");
      await vi.waitFor(() => {
        expect(read_note).toHaveBeenCalled();
      });
      await ws.run(ACTION_IDS.note_open, "zed.md");
      release();
      await slow;

      await expect_open(ws, "zed.md", "zed text");
      if (state === "unsaved") {
        await expect_unsaved_text(ws, "zed.md", "zed text");
      }
    },
  );
});
