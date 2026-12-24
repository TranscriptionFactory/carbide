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

const LONG_NOTE = [
  "# Long",
  "",
  ...Array.from({ length: 200 }, (_, i) => [`para ${String(i)}`, ""]).flat(),
].join("\n");
const FRAME_HEIGHT = 700;
const CONTENT_HEIGHT = 10_700;
const POSITION = 2_000;
const CURSOR_TEXT = "para 40";

vi.setConfig({ testTimeout: 30_000 });

let ws: NoteWorkspace;

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

beforeEach(async () => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  Element.prototype.scrollIntoView = () => undefined;
  ws = await open_note_workspace({
    "long.md": LONG_NOTE,
    "small.md": "small text\n",
  });
  scroller().style.overflowY = "auto";
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(
    CONTENT_HEIGHT,
  );
  vi.spyOn(Element.prototype, "clientHeight", "get").mockReturnValue(
    FRAME_HEIGHT,
  );
});

afterEach(() => {
  ws.close();
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function scroller(): HTMLElement {
  const element = document.querySelector<HTMLElement>(".NoteEditor");
  if (!element) throw new Error("no .NoteEditor");
  return element;
}

const cursor_text = () =>
  ws.app.services.editor.get_editor_view()?.state.selection.$from.parent
    .textContent;

async function editor_is(state: "mounted" | "gone") {
  await vi.waitFor(
    () => {
      expect(ws.app.services.editor.is_mounted()).toBe(state === "mounted");
    },
    { timeout: 15_000 },
  );
}

async function next_frames() {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

async function read_long_note() {
  await ws.open("long.md");
  ws.app.services.editor.set_cursor_from_markdown_offset(
    LONG_NOTE.indexOf(CURSOR_TEXT) + 1,
  );
  expect(cursor_text()).toBe(CURSOR_TEXT);
  scroller().scrollTop = POSITION;
}

async function leave(open_tab: () => unknown) {
  await open_tab();
  await ws.settle();
  await editor_is("gone");
  // The pane shows a different tab, which has its own height.
  scroller().scrollTop = 0;
}

async function expect_position() {
  await editor_is("mounted");
  await ws.settle();
  await next_frames();
  expect(ws.stores.tab.active_tab_id).toBe("long.md");
  expect(scroller().scrollTop).toBe(POSITION);
  expect(cursor_text()).toBe(CURSOR_TEXT);
}

const OTHER_TABS = [
  { name: "Settings", open: () => ws.run(ACTION_IDS.settings_open) },
  { name: "the vault graph", open: () => ws.run(ACTION_IDS.graph_open_as_tab) },
  {
    name: "a search graph",
    open: () => ws.run(ACTION_IDS.search_graph_open, { query: "" }),
  },
  { name: "Bases", open: () => ws.run(ACTION_IDS.bases_open_as_tab) },
  {
    name: "the proposals",
    open: () => ws.run(ACTION_IDS.assistant_open_proposals),
  },
];

describe.each(OTHER_TABS)("the way back from $name to a note", ({ open }) => {
  it("shows the last position after a click on the tab", async () => {
    await read_long_note();
    await leave(open);
    await ws.run(ACTION_IDS.tab_activate, "long.md");
    await expect_position();
  });

  it("shows the last position when the other tab closes", async () => {
    await read_long_note();
    await leave(open);
    await ws.run(ACTION_IDS.tab_close, ws.stores.tab.active_tab_id);
    await expect_position();
  });

  it("shows the last position after a click on the note in the tree", async () => {
    await read_long_note();
    await leave(open);
    await ws.run(ACTION_IDS.note_open, "long.md");
    await expect_position();
  });
});

describe("a tab of a different kind that is open already", () => {
  it("shows the last position after each visit", async () => {
    await read_long_note();
    await leave(() => ws.run(ACTION_IDS.settings_open));
    const settings_id = ws.stores.tab.active_tab_id;
    await ws.run(ACTION_IDS.tab_activate, "long.md");
    await expect_position();

    await leave(() => ws.run(ACTION_IDS.tab_activate, settings_id));
    await ws.run(ACTION_IDS.tab_activate, "long.md");
    await expect_position();
  });

  it("keeps the position when a second tab opens before the way back", async () => {
    await read_long_note();
    await leave(() => ws.run(ACTION_IDS.settings_open));
    await ws.run(ACTION_IDS.graph_open_as_tab);
    await ws.settle();
    await ws.run(ACTION_IDS.tab_activate, "long.md");
    await expect_position();
  });

  it("does not use the position of one note for a different note", async () => {
    await read_long_note();
    await leave(() => ws.run(ACTION_IDS.settings_open));
    await ws.run(ACTION_IDS.note_open, "small.md");
    await editor_is("mounted");
    await ws.settle();
    await next_frames();
    expect(ws.app.services.editor.get_cursor_markdown_offset()).toBe(0);
    expect(scroller().scrollTop).toBe(0);
  });
});
