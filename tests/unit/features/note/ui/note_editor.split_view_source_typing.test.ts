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
// Longer than the debounce of the source pane, as with normal typing.
const KEY_MS = 130;
// The first test in the file also loads the editor modules.
const FIRST_TEST_TIMEOUT_MS = 20_000;
const WITH_LINK = "# Split\n\nold\n\nLink [[b]] here.\n";
const WITH_NO_LINK = "# Split\n\nold\n\nNo link here.\n";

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

function type_in_source_after(
  open: NoteWorkspace,
  anchor: string,
  text: string,
) {
  const view = source_view(open);
  const start = view.state.doc.toString().indexOf(anchor);
  if (start < 0) throw new Error(`a.md: no "${anchor}" in the source pane`);
  view.dispatch({ changes: { from: start + anchor.length, insert: text } });
}

function find_visual(open: NoteWorkspace, anchor: string) {
  let found = -1;
  visual_view(open).state.doc.descendants((node, pos) => {
    const index = node.text?.indexOf(anchor) ?? -1;
    if (index >= 0) found = pos + index;
  });
  if (found < 0) throw new Error(`a.md: no "${anchor}" in the visual pane`);
  return found;
}

function type_in_visual_after(
  open: NoteWorkspace,
  anchor: string,
  text: string,
) {
  const view = visual_view(open);
  const at = find_visual(open, anchor) + anchor.length;
  view.dispatch(view.state.tr.insertText(text, at));
}

async function save(open: NoteWorkspace) {
  await open.run(ACTION_IDS.note_request_save);
  await wait(SYNC_MS);
  return open.read("a.md");
}

describe("text typed in the source pane of a split view", () => {
  describe.each([
    ["with a wiki link", WITH_LINK],
    ["with no wiki link", WITH_NO_LINK],
  ])("in a note %s", (_note, markdown) => {
    it(
      "keeps each space of words typed at a normal speed",
      async () => {
        const open = await open_split(markdown);
        let typed = "";
        for (const key of " one two three") {
          type_in_source_after(open, `old${typed}`, key);
          typed += key;
          await wait(KEY_MS);
        }
        await wait(SYNC_MS);

        const complete = markdown.replace("old", "old one two three");
        expect(open.source_text()).toBe(complete);
        expect(await save(open)).toBe(complete);
      },
      FIRST_TEST_TIMEOUT_MS,
    );

    it.each([
      ["a space", " "],
      ["two spaces", "  "],
      ["a tab", "\t"],
      ["an empty line", "\n\n"],
      ["an open list marker", "\n\n- "],
      ["an open bold marker", " **"],
    ])("keeps %s and the text after it", async (_name, typed) => {
      const open = await open_split(markdown);
      type_in_source_after(open, "old", typed);
      await wait(SYNC_MS);
      const after_pause = markdown.replace("old", `old${typed}`);
      expect(open.source_text()).toBe(after_pause);
      expect(open.stores.editor.open_note?.is_dirty).toBe(true);

      type_in_source_after(open, `old${typed}`, "next");
      await wait(SYNC_MS);

      const complete = markdown.replace("old", `old${typed}next`);
      expect(open.source_text()).toBe(complete);
      expect(open.visual_text()).toContain("next");
      expect(await save(open)).toBe(complete);
      expect(open.source_text()).toBe(complete);
    });

    it("saves a space at the end as it was typed", async () => {
      const open = await open_split(markdown);
      type_in_source_after(open, "old", " ");
      await wait(SYNC_MS);

      const typed = markdown.replace("old", "old ");
      expect(await save(open)).toBe(typed);
      expect(open.source_text()).toBe(typed);
      expect(open.stores.editor.open_note?.is_dirty).toBe(false);
    });

    it("keeps the space between edits that go from pane to pane", async () => {
      const open = await open_split(markdown);
      type_in_visual_after(open, "old", " w1");
      await wait(SYNC_MS);
      type_in_source_after(open, "old w1", " ");
      await wait(SYNC_MS);
      type_in_source_after(open, "old w1 ", "s2");
      await wait(SYNC_MS);
      type_in_visual_after(open, "old w1 s2", " w3");
      await wait(SYNC_MS);

      const complete = markdown.replace("old", "old w1 s2 w3");
      expect(open.source_text()).toBe(complete);
      expect(await save(open)).toBe(complete);
    });

    it("keeps the space when a visual edit is taken back", async () => {
      const open = await open_split(markdown);
      type_in_source_after(open, "old", " ");
      await wait(SYNC_MS);
      const view = visual_view(open);
      const at = find_visual(open, "here.");
      view.dispatch(view.state.tr.insertText("x", at));
      view.dispatch(view.state.tr.delete(at, at + 1));
      await wait(SYNC_MS);

      expect(open.source_text()).toBe(markdown.replace("old", "old "));
    });

    it("keeps a new source edit when a visual edit arrives before it is sent", async () => {
      const open = await open_split(markdown);
      type_in_visual_after(open, "here.", " visual");
      type_in_source_after(open, "old", " ");
      open.app.services.editor.publish_visual_edit();
      await wait(SYNC_MS);

      const complete = markdown
        .replace("old", "old ")
        .replace("here.", "here. visual");
      expect(open.source_text()).toBe(complete);
      expect(open.visual_text()).toContain("here. visual");
    });
  });
});

describe("a real change from outside the source pane", () => {
  it("takes a visual edit after a space in the source pane", async () => {
    const open = await open_split(WITH_LINK);
    type_in_source_after(open, "old", " ");
    await wait(SYNC_MS);

    type_in_visual_after(open, "here.", " visual");
    await wait(SYNC_MS);

    expect(open.source_text()).toContain("here. visual");
  });

  it("takes a rewrite by an agent after a space in the source pane", async () => {
    const open = await open_split(WITH_LINK);
    type_in_source_after(open, "old", " ");
    await wait(SYNC_MS);

    const rewritten = "# Split\n\nagent text\n\nLink [[b]] here.\n";
    open.app.services.editor.replace_markdown_undoable(rewritten);
    await wait(SYNC_MS);

    expect(open.source_text()).toBe(rewritten);
    expect(open.visual_text()).toContain("agent text");
  });

  it("takes a removal of the typed space by the store", async () => {
    const open = await open_split(WITH_LINK);
    type_in_source_after(open, "old", " ");
    await wait(SYNC_MS);

    open.app.services.editor.replace_markdown_undoable(WITH_LINK);
    await wait(SYNC_MS);

    expect(open.source_text()).toBe(WITH_LINK);
  });
});
