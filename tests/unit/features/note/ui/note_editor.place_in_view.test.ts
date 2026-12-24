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

const LINES = [
  "# Long",
  "",
  ...Array.from({ length: 300 }, (_, i) => [`para ${String(i)}`, ""]).flat(),
  "the copper pipe is here",
  "",
  ...Array.from({ length: 300 }, (_, i) => [`tail ${String(i)}`, ""]).flat(),
];
const LONG_NOTE = LINES.join("\n");
const HIT_LINE = LINES.indexOf("the copper pipe is here");

const FRAME_TOP = 40;
const FRAME_HEIGHT = 700;
const BLOCK_HEIGHT = 50;
const CONTENT_HEIGHT = 700 * BLOCK_HEIGHT;

vi.setConfig({ testTimeout: 30_000 });

let workspace: NoteWorkspace | null = null;

class ResizeObserverStub {
  observe() {}
  unobserve() {}
  disconnect() {}
}

function scroller(): HTMLElement {
  const element = document.querySelector<HTMLElement>(".NoteEditor");
  if (!element) throw new Error("no .NoteEditor");
  return element;
}

function block_top(node: Node): number {
  let block: Node = node;
  while (block.parentElement && !block.parentElement.matches(".ProseMirror")) {
    block = block.parentElement;
  }
  const blocks = Array.from(block.parentElement?.children ?? []).filter(
    (child) => child.matches("p, h1"),
  );
  return (
    FRAME_TOP +
    blocks.indexOf(block as Element) * BLOCK_HEIGHT -
    scroller().scrollTop
  );
}

// jsdom has no layout: each block gets a fixed height in a scrolled frame, and
// each element between the frame and the text is as high as the content.
function stub_layout() {
  const frame = scroller();
  frame.style.overflowY = "auto";
  const is_content = (element: Element) =>
    element !== frame && frame.contains(element);
  function height(this: Element) {
    return is_content(this) ? CONTENT_HEIGHT : FRAME_HEIGHT;
  }
  const element_box = Element.prototype;
  const html_box = HTMLElement.prototype;
  vi.spyOn(element_box, "clientHeight", "get").mockImplementation(height);
  vi.spyOn(html_box, "offsetHeight", "get").mockImplementation(height);
  vi.spyOn(element_box, "clientWidth", "get").mockReturnValue(800);
  vi.spyOn(html_box, "offsetWidth", "get").mockReturnValue(800);
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockReturnValue(
    CONTENT_HEIGHT,
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return is_content(this)
        ? new DOMRect(0, FRAME_TOP - frame.scrollTop, 800, CONTENT_HEIGHT)
        : new DOMRect(0, FRAME_TOP, 800, FRAME_HEIGHT);
    },
  );
  Range.prototype.getClientRects = function (this: Range) {
    const rect = new DOMRect(10, block_top(this.startContainer), 8, 20);
    return [rect] as unknown as DOMRectList;
  };
}

async function start(): Promise<NoteWorkspace> {
  workspace = await open_note_workspace({
    "long.md": LONG_NOTE,
    "small.md": "small text\n",
  });
  stub_layout();
  return workspace;
}

beforeEach(() => {
  vi.stubGlobal("ResizeObserver", ResizeObserverStub);
  Element.prototype.scrollIntoView = () => undefined;
});

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
  vi.restoreAllMocks();
});

function click_hit(ws: NoteWorkspace) {
  const note = ws.stores.notes.notes.find(({ path }) => path === "long.md");
  return ws.run(ACTION_IDS.omnibar_confirm_item, {
    kind: "note",
    note,
    score: 1,
    line: HIT_LINE,
  });
}

function cursor_text(ws: NoteWorkspace) {
  const view = ws.app.services.editor.get_editor_view();
  return view?.state.selection.$from.parent.textContent ?? null;
}

function hit_top(): number {
  const hit = Array.from(document.querySelectorAll(".ProseMirror > p")).find(
    ({ textContent }) => textContent === "the copper pipe is here",
  );
  if (!hit) throw new Error("no hit");
  return block_top(hit) - FRAME_TOP;
}

async function next_frames() {
  for (let i = 0; i < 3; i++) {
    await new Promise((resolve) => requestAnimationFrame(resolve));
  }
}

async function expect_hit_in_view(ws: NoteWorkspace) {
  await vi.waitFor(
    () => {
      expect(cursor_text(ws)).toBe("the copper pipe is here");
    },
    { timeout: 15_000 },
  );
  await ws.settle();
  await next_frames();
  expect(hit_top()).toBeGreaterThanOrEqual(0);
  expect(hit_top()).toBeLessThan(FRAME_HEIGHT);
}

async function close_all_tabs(ws: NoteWorkspace) {
  await ws.run(ACTION_IDS.tab_close_all);
  await ws.settle();
  expect(ws.stores.tab.tabs).toEqual([]);
  scroller().scrollTop = 0;
}

describe("the view of a note that opens at a search hit", () => {
  it("shows the hit when the app has no tab", async () => {
    const ws = await start();
    await click_hit(ws);
    await expect_hit_in_view(ws);
  });

  it("shows the hit after all tabs were closed", async () => {
    const ws = await start();
    await ws.open("long.md");
    await close_all_tabs(ws);
    await click_hit(ws);
    await expect_hit_in_view(ws);
  });

  it("shows the hit when a graph tab hides the editor", async () => {
    const ws = await start();
    ws.stores.tab.open_graph_tab("graph", "Graph");
    await ws.settle();
    await click_hit(ws);
    await expect_hit_in_view(ws);
  });

  it("shows the hit when a different note is open", async () => {
    const ws = await start();
    await ws.open("small.md");
    await click_hit(ws);
    await expect_hit_in_view(ws);
  });

  it("shows the hit when a field outside the editor has the focus", async () => {
    const ws = await start();
    await ws.open("long.md");
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    document.getSelection()?.removeAllRanges();
    ws.app.services.editor.scroll_to_line(HIT_LINE);
    await expect_hit_in_view(ws);
    expect(document.activeElement).toBe(field);
  });

  it("shows the hit, not the saved position, in a tab behind", async () => {
    const ws = await start();
    await ws.open("long.md");
    scroller().scrollTop = 2_000;
    await ws.open("small.md");
    await click_hit(ws);
    await expect_hit_in_view(ws);
  });

  it("does not move the view when the hit is already in it", async () => {
    const ws = await start();
    await ws.open("long.md");
    const position = hit_top() - 300;
    scroller().scrollTop = position;
    ws.app.services.editor.scroll_to_line(HIT_LINE);
    await expect_hit_in_view(ws);
    expect(scroller().scrollTop).toBe(position);
  });

  it("does not move the view while the visual editor is hidden", async () => {
    const ws = await start();
    await ws.open("long.md");
    scroller().scrollTop = 900;
    Range.prototype.getClientRects = () =>
      [new DOMRect()] as unknown as DOMRectList;
    ws.app.services.editor.scroll_to_line(HIT_LINE);
    await ws.settle();
    expect(scroller().scrollTop).toBe(900);
  });

  it("brings back the saved position when the user returns to a tab", async () => {
    const ws = await start();
    await ws.open("long.md");
    scroller().scrollTop = 2_000;
    await ws.open("small.md");
    scroller().scrollTop = 0;
    await ws.open("long.md");
    await next_frames();
    expect(scroller().scrollTop).toBe(2_000);
  });
});
