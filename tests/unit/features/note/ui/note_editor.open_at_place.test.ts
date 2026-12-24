/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

const LINES = [
  "# Long",
  "",
  ...Array.from({ length: 40 }, (_, i) => [`para ${String(i)}`, ""]).flat(),
  "## Deep part",
  "",
  "the copper pipe is here",
  "",
];
const LONG_NOTE = LINES.join("\n");
const HIT_LINE = LINES.indexOf("the copper pipe is here");

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;
let scrolled_to: string[] = [];

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  scrolled_to = [];
  Element.prototype.scrollIntoView = function (this: Element) {
    scrolled_to.push(this.textContent ?? "");
  };
});

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

async function start(): Promise<NoteWorkspace> {
  workspace = await open_note_workspace({
    "long.md": LONG_NOTE,
    "small.md": "small text\n",
  });
  return workspace;
}

function cursor_text(ws: NoteWorkspace) {
  const view = ws.app.services.editor.get_editor_view();
  return view?.state.selection.$from.parent.textContent ?? null;
}

async function expect_cursor_at_hit(ws: NoteWorkspace) {
  await vi.waitFor(
    () => {
      expect(cursor_text(ws)).toBe("the copper pipe is here");
    },
    { timeout: 15_000 },
  );
  await ws.settle();
  expect(cursor_text(ws)).toBe("the copper pipe is here");
  expect(ws.stores.editor.pending_line_scroll).toBeNull();
}

async function expect_heading_shown(ws: NoteWorkspace) {
  await vi.waitFor(
    () => {
      expect(scrolled_to).toContain("Deep part");
    },
    { timeout: 15_000 },
  );
  expect(ws.stores.editor.pending_heading_fragment).toBeNull();
}

function click_hit(ws: NoteWorkspace) {
  const note = ws.stores.notes.notes.find(({ path }) => path === "long.md");
  return ws.run(ACTION_IDS.omnibar_confirm_item, {
    kind: "note",
    note,
    score: 1,
    line: HIT_LINE,
  });
}

function open_heading(ws: NoteWorkspace) {
  return ws.run(ACTION_IDS.note_open_wiki_link, {
    raw_path: "long.md#Deep part",
    base_note_path: "small.md",
    source: "wiki",
  });
}

async function close_all_tabs(ws: NoteWorkspace) {
  await ws.run(ACTION_IDS.tab_close_all);
  await ws.settle();
  expect(ws.stores.tab.tabs).toEqual([]);
  expect(ws.stores.editor.open_note).toBeNull();
}

describe("a note that opens at a place", () => {
  it("shows the hit when the app has no tab yet", async () => {
    const ws = await start();
    await click_hit(ws);
    await expect_cursor_at_hit(ws);
  });

  it("shows the heading when the app has no tab yet", async () => {
    const ws = await start();
    await open_heading(ws);
    await expect_heading_shown(ws);
  });

  it("shows the hit after all tabs were closed", async () => {
    const ws = await start();
    await ws.open("small.md");
    await close_all_tabs(ws);
    await click_hit(ws);
    await expect_cursor_at_hit(ws);
  });

  it("shows the hit in the note that was closed last", async () => {
    const ws = await start();
    await ws.open("long.md");
    await close_all_tabs(ws);
    await click_hit(ws);
    await expect_cursor_at_hit(ws);
  });

  it("shows the hit when a graph tab hides the editor", async () => {
    const ws = await start();
    ws.stores.tab.open_graph_tab("graph", "Graph");
    await ws.settle();
    await click_hit(ws);
    await expect_cursor_at_hit(ws);
  });

  it("shows the hit when a note is open", async () => {
    const ws = await start();
    await ws.open("small.md");
    await click_hit(ws);
    await expect_cursor_at_hit(ws);
  });

  it("opens the next note at its top", async () => {
    const ws = await start();
    await click_hit(ws);
    await expect_cursor_at_hit(ws);
    await close_all_tabs(ws);
    await ws.open("small.md");
    expect(ws.stores.editor.open_note?.meta.path).toBe(
      as_note_path("small.md"),
    );
    expect(ws.app.services.editor.get_cursor_markdown_offset()).toBe(0);
  });
});
