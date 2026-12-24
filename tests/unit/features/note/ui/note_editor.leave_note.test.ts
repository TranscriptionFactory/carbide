/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

vi.mock("$lib/shared/adapters/tauri_invoke", () => ({
  tauri_invoke: vi.fn().mockResolvedValue(null),
}));

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";
import { as_note_path, as_vault_id } from "$lib/shared/types/ids";

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

async function workspace_on(path: string): Promise<NoteWorkspace> {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  workspace = await open_note_workspace({
    "a.md": "text\n",
    "b.md": "other\n",
  });
  await workspace.open(path);
  return workspace;
}

function tab_of(ws: NoteWorkspace, path: string) {
  const tab = ws.stores.tab.find_tab_in_pane("primary", as_note_path(path));
  if (!tab) throw new Error(`${path} has no tab`);
  return tab;
}

async function click_tab(ws: NoteWorkspace, id: string) {
  await ws.run(ACTION_IDS.tab_activate, id);
  await ws.settle();
}

async function open_assistant_session(ws: NoteWorkspace) {
  const session = ws.stores.assistant_sessions.create({
    title: "chat",
  } as never);
  await ws.run(ACTION_IDS.assistant_open_session, session.id);
}

type Leave = [string, (ws: NoteWorkspace) => Promise<unknown>];

const LEAVES: Leave[] = [
  ["a PDF of the tree", (ws) => ws.run(ACTION_IDS.document_open, "paper.pdf")],
  ["a canvas", (ws) => ws.run(ACTION_IDS.document_open, "board.canvas")],
  ["the vault graph", (ws) => ws.run(ACTION_IDS.graph_open_as_tab)],
  ["a search graph", (ws) => ws.run(ACTION_IDS.search_graph_open)],
  ["the bases tab", (ws) => ws.run(ACTION_IDS.bases_open_as_tab)],
  ["the settings", (ws) => ws.run(ACTION_IDS.settings_open)],
  ["an assistant session", open_assistant_session],
  ["the proposal review", (ws) => ws.run(ACTION_IDS.assistant_open_proposals)],
];

describe("a note that is left for a tab of a different kind", () => {
  it.each(LEAVES)(
    "keeps the text typed just before the open of %s",
    async (_, leave) => {
      const ws = await workspace_on("a.md");
      ws.type_in_visual_pane("ONE ");

      await leave(ws);
      await ws.settle();
      expect(ws.stores.tab.active_tab?.kind).not.toBe("note");
      await click_tab(ws, tab_of(ws, "a.md").id);

      await vi.waitFor(() => {
        expect(ws.visual_text()).toBe("ONE text");
      });
      expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
      await ws.run(ACTION_IDS.note_request_save);
      expect(await ws.read("a.md")).toContain("ONE text");
    },
  );

  it.each(LEAVES)(
    "keeps older unsaved text at the open of %s",
    async (_, leave) => {
      const ws = await workspace_on("a.md");
      ws.type_in_visual_pane("ONE ");
      await vi.waitFor(() => {
        expect(ws.stores.editor.open_note?.markdown).toContain("ONE text");
      });

      await leave(ws);
      await ws.settle();
      await click_tab(ws, tab_of(ws, "a.md").id);

      await vi.waitFor(() => {
        expect(ws.visual_text()).toBe("ONE text");
      });
      expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
    },
  );

  it.each(LEAVES)(
    "does not put that text in the note that is opened after %s",
    async (_, leave) => {
      const ws = await workspace_on("a.md");
      ws.type_in_visual_pane("ONE ");

      const left = leave(ws);
      await Promise.all([left, ws.open("b.md")]);
      await ws.open("b.md");

      await vi.waitFor(() => {
        expect(ws.visual_text()).toBe("other");
      });
      expect(ws.stores.editor.open_note?.markdown).toBe("other\n");
      expect(ws.stores.editor.open_note?.is_dirty).toBe(false);
      expect(await ws.read("b.md")).toBe("other\n");
      expect(await ws.read("a.md")).toBe("text\n");
    },
  );

  it("keeps the text typed just before the omnibar opens a different note", async () => {
    const ws = await workspace_on("a.md");
    const note = ws.stores.notes.notes.find((entry) => entry.path === "b.md");
    ws.type_in_visual_pane("ONE ");

    await ws.run(ACTION_IDS.omnibar_confirm_item, {
      kind: "note",
      note,
      score: 1,
    });
    await ws.settle();
    await vi.waitFor(() => {
      expect(ws.visual_text()).toBe("other");
    });
    await click_tab(ws, tab_of(ws, "a.md").id);

    await vi.waitFor(() => {
      expect(ws.visual_text()).toBe("ONE text");
    });
  });

  it("saves the text when the window closes with the PDF open", async () => {
    const ws = await workspace_on("a.md");
    ws.type_in_visual_pane("ONE ");
    await ws.run(ACTION_IDS.document_open, "paper.pdf");
    await ws.settle();

    await ws.run(ACTION_IDS.app_close_requested);
    expect(ws.stores.ui.tab_close_confirm.tab_id).toBe(tab_of(ws, "a.md").id);
    await ws.run(ACTION_IDS.tab_confirm_close_save);

    expect(await ws.read("a.md")).toContain("ONE text");
  });
});

describe("a vault change just after the user typed", () => {
  const OTHER_VAULT = as_vault_id("test_vault_002");

  it.each([["the note"], ["a PDF"]])(
    "saves the text, and the new vault does not get it, with %s shown",
    async (shown) => {
      const ws = await workspace_on("a.md");
      const write_note = vi.spyOn(ws.ports.notes, "write_and_index_note");
      const write_plain = vi.spyOn(ws.ports.notes, "write_note");
      const old_vault = ws.stores.vault.vault?.id;
      ws.type_in_visual_pane("ONE ");
      if (shown === "a PDF") {
        await ws.run(ACTION_IDS.document_open, "paper.pdf");
        await ws.settle();
      }

      await ws.run(ACTION_IDS.vault_select, OTHER_VAULT);
      expect(ws.stores.ui.change_vault.confirm_discard_open).toBe(true);
      await ws.run(ACTION_IDS.vault_confirm_save_change);
      await ws.settle();

      expect(ws.stores.vault.vault?.id).toBe(OTHER_VAULT);
      expect(await ws.read("a.md")).toContain("ONE text");
      for (const [vault_id] of [
        ...write_note.mock.calls,
        ...write_plain.mock.calls,
      ]) {
        expect(vault_id).toBe(old_vault);
      }
    },
  );

  it("does not put discarded text in a note of the new vault with the same path", async () => {
    const ws = await workspace_on("a.md");
    ws.type_in_visual_pane("ONE ");
    await ws.run(ACTION_IDS.document_open, "paper.pdf");
    await ws.settle();

    await ws.run(ACTION_IDS.vault_select, OTHER_VAULT);
    await ws.run(ACTION_IDS.vault_confirm_discard_change);
    await ws.settle();
    expect(ws.stores.vault.vault?.id).toBe(OTHER_VAULT);
    await ws.open("a.md");

    await vi.waitFor(() => {
      expect(ws.visual_text()).toBe("text");
    });
    expect(ws.stores.editor.open_note?.is_dirty).toBe(false);
    expect(await ws.read("a.md")).toBe("text\n");
  });
});
