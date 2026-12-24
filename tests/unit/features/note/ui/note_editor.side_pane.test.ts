/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

import { TextSelection } from "prosemirror-state";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { as_note_path } from "$lib/shared/types/ids";
import type { ToolbarVisibility } from "$lib/shared/types/editor_settings";
import {
  expect_side,
  open_side_by_side,
  type_in_side,
} from "../../../helpers/side_pane_harness";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";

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

function focus_pane(ws: NoteWorkspace, pane: "primary" | "secondary") {
  ws.stores.tab.set_active_pane(pane);
}

function set_toolbar(ws: NoteWorkspace, mode: ToolbarVisibility) {
  ws.stores.ui.set_editor_settings({
    ...ws.stores.ui.editor_settings,
    editor_toolbar_visibility: mode,
  });
}

async function expect_primary_unsaved(ws: NoteWorkspace, path: string) {
  await ws.settle();
  expect(ws.stores.editor.open_note?.meta.path).toBe(path);
  expect(ws.stores.editor.open_note?.markdown).toContain("SIDE b text");
  expect(ws.stores.editor.open_note?.is_dirty).toBe(true);
  const tab = ws.stores.tab.find_tab_in_pane("primary", as_note_path(path));
  expect(tab?.is_dirty).toBe(true);
  await ws.run(ACTION_IDS.note_request_save);
  expect(await ws.read(path)).toContain("SIDE b text");
}

const OPENERS: [string, (ws: NoteWorkspace) => Promise<unknown>][] = [
  ["the tree", (ws) => ws.run(ACTION_IDS.note_open, "b.md")],
  [
    "a wiki link",
    (ws) =>
      ws.run(ACTION_IDS.note_open_wiki_link, {
        raw_path: "b",
        base_note_path: "a.md",
        source: "wiki",
      }),
  ],
];

describe("an open in the primary pane of a note with unsaved text in the side pane", () => {
  it.each(OPENERS)("shows that text through %s", async (_name, open) => {
    const ws = await side_by_side("b.md");
    await type_in_side(ws, "SIDE ");
    focus_pane(ws, "primary");

    await open(ws);

    expect(ws.visual_text()).toContain("SIDE b text");
    await expect_primary_unsaved(ws, "b.md");
  });

  it.each(OPENERS)(
    "shows that text through %s when the side pane shows a different note",
    async (_name, open) => {
      const ws = await side_by_side("b.md");
      await type_in_side(ws, "SIDE ");
      await ws.run(ACTION_IDS.note_open, "c.md");
      await expect_side(ws, "c.md");
      focus_pane(ws, "primary");

      await open(ws);

      expect(ws.visual_text()).toContain("SIDE b text");
      await expect_primary_unsaved(ws, "b.md");
    },
  );

  it("shows that text in source mode", async () => {
    const ws = await side_by_side("b.md");
    await type_in_side(ws, "SIDE ");
    focus_pane(ws, "primary");
    await ws.run(ACTION_IDS.editor_toggle_mode);
    await ws.source_ready();

    await ws.run(ACTION_IDS.note_open, "b.md");
    await ws.settle();

    expect(ws.source_text()).toBe("SIDE b text\n");
    await expect_primary_unsaved(ws, "b.md");
  });

  it("shows that text through a clean tab of the primary pane", async () => {
    const ws = await side_by_side("c.md");
    focus_pane(ws, "primary");
    await ws.open("b.md");
    await ws.open("a.md");
    focus_pane(ws, "secondary");
    await ws.run(ACTION_IDS.note_open, "b.md");
    await expect_side(ws, "b.md");
    await type_in_side(ws, "SIDE ");
    focus_pane(ws, "primary");

    const tab = ws.stores.tab.find_tab_in_pane("primary", as_note_path("b.md"));
    await ws.run(ACTION_IDS.tab_activate, tab?.id);

    expect(ws.visual_text()).toContain("SIDE b text");
    await expect_primary_unsaved(ws, "b.md");
  });

  it("reads the file when the side pane has no unsaved text", async () => {
    const ws = await side_by_side("b.md");
    focus_pane(ws, "primary");
    await ws.run(ACTION_IDS.note_open, "b.md");
    await ws.settle();
    expect(ws.visual_text()).toContain("b text");
    expect(ws.stores.editor.open_note?.is_dirty).toBe(false);
  });
});

function side_cursor_text(ws: NoteWorkspace) {
  const view = ws.app.secondary_editor_manager.get_editor()?.get_editor_view();
  return view?.state.selection.$from.parent.textContent;
}

function record_scrolls() {
  const scrolled: string[] = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled.push(this.textContent ?? "");
  };
  return scrolled;
}

type Place = [string, string, (ws: NoteWorkspace) => Promise<unknown>];

describe("an open at a place while the side pane has the focus", () => {
  const LINES: Place[] = [
    [
      "a line",
      "alpha text",
      (ws) => ws.run(ACTION_IDS.note_open, { note_path: "long.md", line: 4 }),
    ],
    [
      "the line of a link",
      "alpha text",
      (ws) =>
        ws.run(ACTION_IDS.note_open_wiki_link, {
          raw_path: "long.md",
          base_note_path: "a.md",
          source: "markdown",
          line: 4,
        }),
    ],
  ];
  const HEADINGS: Place[] = [
    [
      "a heading",
      "Beta",
      (ws) =>
        ws.run(ACTION_IDS.note_open, {
          note_path: "long.md",
          initial_fragment: "Beta",
        }),
    ],
    [
      "the heading of a wiki link",
      "Beta",
      (ws) =>
        ws.run(ACTION_IDS.note_open_wiki_link, {
          raw_path: "long#Beta",
          base_note_path: "a.md",
          source: "wiki",
        }),
    ],
  ];

  function expect_primary_untouched(ws: NoteWorkspace) {
    expect(ws.stores.editor.open_note?.meta.path).toBe("a.md");
    expect(ws.stores.editor.pending_line_scroll).toBeNull();
    expect(ws.stores.editor.pending_heading_fragment).toBeNull();
  }

  it.each([["b.md"], ["long.md"]])(
    "goes to the place when the side pane shows %s",
    async (shown_path) => {
      for (const [name, text, open] of LINES) {
        const ws = await side_by_side(shown_path);
        await open(ws);
        await expect_side(ws, "long.md");
        await vi.waitFor(() => {
          expect(side_cursor_text(ws), name).toBe(text);
        });
        expect_primary_untouched(ws);
        ws.close();
        workspace = null;
      }
      for (const [name, text, open] of HEADINGS) {
        const ws = await side_by_side(shown_path);
        const scrolled = record_scrolls();
        await open(ws);
        await expect_side(ws, "long.md");
        await vi.waitFor(() => {
          expect(scrolled, name).toContain(text);
        });
        expect_primary_untouched(ws);
        ws.close();
        workspace = null;
      }
    },
  );

  it("does not go to an old place at a later open", async () => {
    const ws = await side_by_side("b.md");
    await ws.run(ACTION_IDS.note_open, { note_path: "long.md", line: 4 });
    await ws.run(ACTION_IDS.note_open, "c.md");
    await expect_side(ws, "c.md");
    await ws.run(ACTION_IDS.note_open, "long.md");
    await expect_side(ws, "long.md");
    expect(side_cursor_text(ws)).toBe("intro");
  });
});

describe("the formatting toolbar of the side pane", () => {
  function side_toolbars() {
    return document.querySelectorAll(".SecondaryNoteEditor .FormattingToolbar")
      .length;
  }

  it("shows with the setting Always Show and follows the setting", async () => {
    const ws = await side_by_side("b.md");
    await vi.waitFor(() => {
      expect(side_toolbars()).toBe(1);
    });

    set_toolbar(ws, "always_hide");
    await ws.settle();
    expect(side_toolbars()).toBe(0);

    set_toolbar(ws, "always_show");
    await ws.settle();
    expect(side_toolbars()).toBe(1);
  });

  it("does not show in a pane that opens with Always Hide", async () => {
    workspace = await open_note_workspace({ "a.md": "a\n", "b.md": "b\n" });
    set_toolbar(workspace, "always_hide");
    await workspace.open("a.md");
    await workspace.show_side_pane();
    await workspace.run(ACTION_IDS.tab_open_to_side, "b.md");
    await expect_side(workspace, "b.md");
    expect(side_toolbars()).toBe(0);
  });

  it("shows again in a pane that closes and opens", async () => {
    const ws = await side_by_side("b.md");
    const tab = ws.stores.tab.secondary_tab;
    await ws.run(ACTION_IDS.tab_close, tab?.id);
    await ws.settle();
    focus_pane(ws, "primary");
    await ws.run(ACTION_IDS.tab_open_to_side, "c.md");
    await expect_side(ws, "c.md");
    await vi.waitFor(() => {
      expect(side_toolbars()).toBe(1);
    });
  });

  it("formats the text of the side pane", async () => {
    const ws = await side_by_side("b.md");
    const view = await ws.side_view();

    view.dispatch(
      view.state.tr.setSelection(TextSelection.create(view.state.doc, 1, 2)),
    );
    await vi.waitFor(() => {
      expect(side_toolbars()).toBe(1);
    });
    const bold = [
      ...document.querySelectorAll<HTMLButtonElement>(
        ".SecondaryNoteEditor .FormattingToolbar__button",
      ),
    ].find((button) => button.title.startsWith("Bold"));
    bold?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
    bold?.click();
    expect(ws.app.secondary_editor_manager.get_editor()?.get_markdown()).toBe(
      "**b** text\n",
    );
    expect(ws.visual_text()).toContain("a text");
  });
});
