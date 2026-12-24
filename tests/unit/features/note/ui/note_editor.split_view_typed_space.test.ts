/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "../../../helpers/note_workspace_harness";

vi.mock(
  "$lib/app/context/app_context.svelte",
  () => import("../../../helpers/mock_app_context"),
);

// Longer than the debounce of the visual pane and of the source pane.
const SYNC_MS = 400;

let workspace: NoteWorkspace | null = null;

afterEach(() => {
  workspace?.close();
  workspace = null;
  document.body.innerHTML = "";
});

function wait(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function open_split(markdown: string) {
  workspace = await open_note_workspace({ "a.md": markdown });
  await workspace.open("a.md");
  await workspace.split();
  return workspace;
}

function visual_view({ app }: NoteWorkspace) {
  const view = app.services.editor.get_editor_view();
  if (!view) throw new Error("a.md: no visual pane");
  return view;
}

function source_view({ stores }: NoteWorkspace) {
  const view = stores.editor.source_view_getter?.();
  if (!view) throw new Error("a.md: no source pane");
  return view;
}

function type_at_visual_end(open: NoteWorkspace, text: string) {
  const view = visual_view(open);
  let end = 0;
  view.state.doc.descendants((node, pos) => {
    if (node.isText) end = pos + node.nodeSize;
  });
  view.dispatch(view.state.tr.insertText(text, end));
}

function type_at_source_end(open: NoteWorkspace, text: string) {
  const view = source_view(open);
  const from = view.state.doc.toString().trimEnd().length;
  view.dispatch({ changes: { from, insert: text } });
}

function focus(element: HTMLElement) {
  element.dispatchEvent(new FocusEvent("focus"));
}

describe("text typed in the visual pane of a split view", () => {
  it.each([
    ["with no line end", "# Split\n\nold"],
    ["with a line end", "# Split\n\nold\n"],
    ["with other list markers", "*  item\n\nold"],
  ])("keeps a space typed after a source edit: %s", async (_name, markdown) => {
    const open = await open_split(markdown);
    type_at_source_end(open, " para");
    await wait(SYNC_MS);

    type_at_visual_end(open, " ");
    await wait(SYNC_MS);
    type_at_visual_end(open, "visual");
    await wait(SYNC_MS);

    expect(open.visual_text()).toContain("old para visual");
    expect(open.source_text()).toContain("old para visual");
  });

  it("keeps a space that is the first edit of the note", async () => {
    const open = await open_split("# Split\n\nold");

    type_at_visual_end(open, " ");
    await wait(SYNC_MS);
    type_at_visual_end(open, "visual");
    await wait(SYNC_MS);

    expect(open.source_text()).toContain("old visual");
  });

  it("does not take the first character out and put it back", async () => {
    const open = await open_split("# Split\n\nold");
    const { dom } = visual_view(open);
    const texts = new Set<string | null>();
    const observer = new MutationObserver(() => texts.add(dom.textContent));
    observer.observe(dom, {
      childList: true,
      characterData: true,
      subtree: true,
    });

    type_at_visual_end(open, "x");
    await wait(SYNC_MS);
    observer.disconnect();

    expect([...texts]).toEqual(["Splitoldx"]);
  });

  it("keeps both edits when the focus goes from source to visual at once", async () => {
    const open = await open_split("# Split\n\nold");

    type_at_source_end(open, " para");
    focus(visual_view(open).dom);
    type_at_visual_end(open, " visual");
    await wait(SYNC_MS);

    expect(open.visual_text()).toBe("Splitold para visual");
    expect(open.source_text()).toContain("old para visual");
  });

  it("keeps both edits when the focus goes from visual to source at once", async () => {
    const open = await open_split("# Split\n\nold");

    type_at_visual_end(open, " vis");
    await open.settle();
    type_at_visual_end(open, "ual");
    focus(source_view(open).contentDOM);
    await open.settle();
    type_at_source_end(open, " source");
    await wait(SYNC_MS);

    expect(open.visual_text()).toBe("Splitold visual source");
    expect(open.source_text()).toContain("old visual source");
  });

  it.each([
    ["the first edit", [" one"]],
    ["the second edit", [" one", " two"]],
    ["the third edit", [" one", " two", " three"]],
  ])("saves %s at once", async (_name, edits) => {
    const open = await open_split("# Split\n\nold");
    for (const edit of edits) {
      await wait(SYNC_MS);
      type_at_visual_end(open, edit);
    }
    await open.settle();

    await open.run(ACTION_IDS.note_request_save);
    await wait(SYNC_MS);

    const text = `old${edits.join("")}`;
    expect(await open.read("a.md")).toContain(text);
    expect(open.visual_text()).toContain(text);
  });

  it("still takes a source edit", async () => {
    const open = await open_split("# Split\n\nold");
    type_at_visual_end(open, " visual");
    await wait(SYNC_MS);

    type_at_source_end(open, " source");
    await wait(SYNC_MS);

    expect(open.visual_text()).toBe("Splitold visual source");
  });
});
