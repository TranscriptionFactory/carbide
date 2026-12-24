/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { as_note_path } from "$lib/shared/types/ids";
import {
  focus_typed_pane,
  open_note_in,
  saved_text,
  type_after,
  TYPED_PANES,
  wait_for_sync,
  type EditorViewMode,
} from "../../../helpers/editor_mode_harness";
import type { NoteWorkspace } from "../../../helpers/note_workspace_harness";

vi.setConfig({ testTimeout: 30_000 });

const PLAIN = "a text\n";

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  Reflect.deleteProperty(navigator, "clipboard");
});

async function open_in(mode: EditorViewMode, markdown: string) {
  workspace = await open_note_in(mode, markdown);
  return workspace;
}

function add_reference(ws: NoteWorkspace) {
  ws.stores.reference.set_library_items([
    { id: "smith2020", type: "article-journal", title: "Some Paper" },
  ]);
}

describe("a citation from the references panel", () => {
  it.each(TYPED_PANES)("keeps typed text, %s, %s pane", async (mode, pane) => {
    const ws = await open_in(mode, PLAIN);
    add_reference(ws);
    type_after(ws, pane, "a text");
    await ws.run("reference.insert_citation", "smith2020");
    const saved = await saved_text(ws);
    expect(saved).toContain("a text typed");
    expect(saved).toContain("[@smith2020]");
    expect(saved).toContain("citekey: smith2020");
  });

  it("keeps older source edits and goes to the source cursor", async () => {
    const ws = await open_in("source mode", "a text\n\n*  item\n");
    add_reference(ws);
    type_after(ws, "source", "a text");
    await wait_for_sync();
    await ws.run("reference.insert_citation", "smith2020");
    const saved = await saved_text(ws);
    expect(saved).toContain("a text typed[@smith2020]\n\n*  item\n");
    expect(saved).toContain("citekey: smith2020");
    expect(ws.source_text()).toBe(saved);
  });
});

describe("text put in the note by an action", () => {
  it.each(TYPED_PANES)("keeps typed text, %s, %s pane", async (mode, pane) => {
    const ws = await open_in(mode, PLAIN);
    type_after(ws, pane, "a text");
    focus_typed_pane(ws, pane);
    ws.app.services.editor.insert_text("[[Other]]");
    const saved = await saved_text(ws);
    expect(saved).toContain("a text typed");
    expect(saved).toContain("[[Other]]");
  });

  const IMAGE = {
    bytes: new Uint8Array([1]),
    mime_type: "image/png",
    file_name: "shot.png",
  };
  const ACTIONS: [string, string, (ws: NoteWorkspace) => Promise<unknown>][] = [
    [
      "a suggested link",
      "[[Other]]",
      (ws) => ws.run(ACTION_IDS.links_insert_suggested_link, "Other"),
    ],
    [
      "a pasted image",
      "![shot](",
      (ws) =>
        ws.run(ACTION_IDS.note_insert_pasted_image, {
          note_id: as_note_path("a.md"),
          note_path: as_note_path("a.md"),
          image: IMAGE,
        }),
    ],
    [
      "HTML of the clipboard as Markdown",
      "pasted words",
      (ws) => ws.run(ACTION_IDS.note_paste_html_as_markdown),
    ],
    [
      "an HTML artifact",
      "![[page.html]]",
      (ws) => {
        vi.spyOn(
          ws.app.services.document,
          "save_html_artifact",
        ).mockResolvedValue({ html_path: "page.html" } as never);
        return ws.run(ACTION_IDS.document_paste_html_artifact);
      },
    ],
  ];

  describe.each(ACTIONS)("%s", (_name, inserted, insert) => {
    it.each(TYPED_PANES)(
      "keeps typed text, %s, %s pane",
      async (mode, pane) => {
        const html = new Blob(["<p>pasted words</p>"]);
        Object.assign(html, {
          text: () => Promise.resolve("<p>pasted words</p>"),
        });
        Object.defineProperty(navigator, "clipboard", {
          configurable: true,
          value: {
            read: () =>
              Promise.resolve([
                { types: ["text/html"], getType: () => Promise.resolve(html) },
              ]),
          },
        });
        const ws = await open_in(mode, PLAIN);
        type_after(ws, pane, "a text");
        focus_typed_pane(ws, pane);

        await insert(ws);

        const saved = await saved_text(ws);
        expect(saved).toContain("a text typed");
        expect(saved).toContain(inserted);
      },
    );
  });

  it("replaces the source selection", async () => {
    const ws = await open_in("source mode", PLAIN);
    const view = ws.stores.editor.source_view_getter?.();
    view?.dispatch({ selection: { anchor: 0, head: 1 } });
    ws.app.services.editor.insert_text("[[Other]]");
    expect(await saved_text(ws)).toBe("[[Other]] text\n");
  });
});
