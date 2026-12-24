/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { as_note_path } from "$lib/shared/types/ids";
import type { Pane } from "$lib/features/tab";
import type { NoteWorkspace } from "../../../helpers/note_workspace_harness";
import { open_side_by_side } from "../../../helpers/side_pane_harness";

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;

beforeEach(() => {
  const html = new Blob(["<p>pasted words</p>"]);
  Object.assign(html, { text: () => Promise.resolve("<p>pasted words</p>") });
  const item = { types: ["text/html"], getType: () => Promise.resolve(html) };
  Object.defineProperty(navigator, "clipboard", {
    configurable: true,
    value: { read: () => Promise.resolve([item]) },
  });
});

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  Reflect.deleteProperty(navigator, "clipboard");
  vi.restoreAllMocks();
});

async function focused_on(pane: Pane) {
  const ws = await open_side_by_side("b.md");
  workspace = ws;
  ws.stores.tab.set_active_pane(pane);
  return ws;
}

async function texts(ws: NoteWorkspace) {
  await ws.settle();
  return {
    primary: String(ws.app.services.editor.get_live_markdown()),
    secondary: String(
      ws.app.secondary_editor_manager.get_editor()?.get_live_markdown(),
    ),
  };
}

function image_request(path: string) {
  return {
    note_id: as_note_path(path),
    note_path: as_note_path(path),
    image: {
      bytes: new Uint8Array([1]),
      mime_type: "image/png",
      file_name: "shot.png",
    },
  };
}

const PANES: [Pane, string, Pane][] = [
  ["primary", "a.md", "secondary"],
  ["secondary", "b.md", "primary"],
];

const INSERTS: [
  string,
  string,
  (ws: NoteWorkspace, path: string) => Promise<unknown>,
][] = [
  [
    "a suggested link",
    "[[Other]]",
    (ws) => ws.run(ACTION_IDS.links_insert_suggested_link, "Other"),
  ],
  [
    "a citation",
    "[@smith2020]",
    (ws) => {
      ws.stores.reference.set_library_items([
        { id: "smith2020", type: "article-journal", title: "Some Paper" },
      ]);
      return ws.run("reference.insert_citation", "smith2020");
    },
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
  [
    "a pasted image",
    "![shot](",
    (ws, path) =>
      ws.run(ACTION_IDS.note_insert_pasted_image, image_request(path)),
  ],
  [
    "a pasted image with the dialog",
    "![shot](",
    async (ws, path) => {
      await ws.run(ACTION_IDS.note_request_image_paste, image_request(path));
      await ws.run(ACTION_IDS.note_confirm_image_paste);
    },
  ],
  [
    "a dropped file",
    "![shot](",
    (ws, path) =>
      ws.run(ACTION_IDS.note_insert_dropped_file, image_request(path)),
  ],
];

describe.each(INSERTS)("%s", (_name, inserted, insert) => {
  it.each(PANES)(
    "goes to the pane that has the focus: %s",
    async (pane, path, other) => {
      const ws = await focused_on(pane);
      const before = await texts(ws);

      await insert(ws, path);

      const after = await texts(ws);
      expect(after[pane]).toContain(inserted);
      expect(after[pane]).toContain(before[pane].trim());
      expect(after[other]).toBe(before[other]);
      expect(ws.stores.tab.find_tab_in_pane(pane, as_note_path(path))).toEqual(
        expect.objectContaining({ is_dirty: true }),
      );
    },
  );
});

it("puts an image in its own note after the focus moves", async () => {
  const ws = await focused_on("secondary");
  const pasted = ws.run(
    ACTION_IDS.note_insert_pasted_image,
    image_request("b.md"),
  );
  ws.stores.tab.set_active_pane("primary");
  await pasted;

  const after = await texts(ws);
  expect(after.secondary).toContain("![shot](");
  expect(after.primary).toBe("a text\n");
});
