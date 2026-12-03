/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, afterEach } from "vitest";
import { TextSelection } from "prosemirror-state";
import { undo } from "prosemirror-history";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { trailing_paragraph_plugin_key } from "$lib/features/editor/adapters/trailing_paragraph_plugin";
import {
  last_dirty,
  pos_of,
  start_pane,
  switch_note,
  text_end,
  type_at,
  type PaneSession,
} from "../helpers/shared_note_sessions";

function expect_same_document(a: PaneSession, b: PaneSession) {
  expect(b.view.state.doc.eq(a.view.state.doc)).toBe(true);
  expect(b.session.get_markdown()).toBe(a.session.get_markdown());
}

function seeded_random(seed: number) {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

describe("one document per note across panes", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("shows an edit in pane A in pane B without a save", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n\nbeta\n");
    const b = await start_pane(port, "alpha\n\nbeta\n");

    type_at(a.view, 6, " one");

    expect(b.session.get_markdown()).toBe("alpha one\n\nbeta\n");
    expect_same_document(a, b);
  });

  it("keeps each pane's own cursor and selection", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n\nbeta gamma\n");
    const b = await start_pane(port, "alpha\n\nbeta gamma\n");
    const gamma_pos = pos_of(b.view, "gamma");
    b.view.dispatch(
      b.view.state.tr.setSelection(
        TextSelection.create(b.view.state.doc, gamma_pos, gamma_pos + 5),
      ),
    );
    const selected_before = b.session.get_selected_text?.();

    type_at(a.view, 1, "ALPHA ");

    expect(b.session.get_selected_text?.()).toBe(selected_before);
    expect(b.view.state.selection.from).toBe(gamma_pos + 6);
    expect(a.view.state.selection.from).toBe(7);
  });

  it("opens a second pane on the live doc, not the stale markdown it was given", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    type_at(a.view, text_end(a.view), " unsaved");

    const b = await start_pane(port, "alpha\n");

    expect(b.session.get_markdown()).toBe("alpha unsaved\n");
    expect(last_dirty(b)).toBe(true);
    expect_same_document(a, b);
  });

  it("holds the equality invariant under random interleaved edits from both panes", async () => {
    const port = create_prosemirror_editor_port();
    const initial = "one two three\n\nfour five six\n\n- seven\n- eight\n";
    const a = await start_pane(port, initial);
    const b = await start_pane(port, initial);
    const random = seeded_random(7);

    for (let i = 0; i < 300; i++) {
      const pane = random() < 0.5 ? a : b;
      const { state } = pane.view;
      const pos = TextSelection.near(
        state.doc.resolve(Math.floor(random() * state.doc.content.size)),
      ).from;
      if (random() < 0.6) {
        type_at(pane.view, pos, random() < 0.2 ? "**b** " : "x");
      } else {
        const to = Math.min(
          pos + 1 + Math.floor(random() * 4),
          text_end(pane.view),
        );
        if (to > pos) pane.view.dispatch(state.tr.delete(pos, to));
      }
      expect(b.view.state.doc.eq(a.view.state.doc)).toBe(true);
    }
    expect_same_document(a, b);
  });

  it("does not broadcast a peer's appended steps back to the source", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    const b = await start_pane(port, "alpha\n");
    expect(trailing_paragraph_plugin_key.get(b.view.state)).toBeDefined();
    const a_before_dispatch = a.view.state;
    let a_updates = 0;
    const original = a.view.updateState.bind(a.view);
    a.view.updateState = (state) => {
      a_updates++;
      original(state);
    };

    type_at(a.view, text_end(a.view), "!");

    expect(a_updates).toBe(1);
    expect(a.view.state.doc.lastChild?.content.size).toBe(0);
    expect(a.view.state.doc).not.toBe(a_before_dispatch.doc);
    expect_same_document(a, b);
  });

  it("resyncs a peer from the live doc when a step cannot apply, losing no text", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n\nbeta\n");
    const b = await start_pane(port, "alpha\n\nbeta\n");
    type_at(b.view, 1, "B ");
    expect_same_document(a, b);

    const size = b.view.state.doc.content.size;
    b.view.updateState(b.view.state.apply(b.view.state.tr.delete(1, size - 2)));
    const a_end = pos_of(a.view, "beta") + 4;
    expect(a_end).toBeGreaterThan(b.view.state.doc.content.size);

    type_at(a.view, a_end, " tail");

    expect(a.session.get_markdown()).toBe("B alpha\n\nbeta tail\n");
    expect_same_document(a, b);
  });

  it("writes one content: a save from either pane leaves both clean on the same bytes", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    const b = await start_pane(port, "alpha\n");
    type_at(a.view, text_end(a.view), " from-a");
    type_at(b.view, 1, "from-b ");

    const written = b.session.get_markdown();
    b.session.mark_clean(written);

    expect(written).toBe("from-b alpha from-a\n");
    expect(a.session.get_markdown()).toBe(written);
    expect(a.session.is_dirty()).toBe(false);
    expect(last_dirty(a)).toBe(false);
  });

  it("makes last-writer-wins impossible: the second pane has nothing different to write", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    const b = await start_pane(port, "alpha\n");
    const disk: string[] = [];
    function save(pane: PaneSession) {
      if (!pane.session.is_dirty()) return;
      const markdown = pane.session.get_markdown();
      disk.push(markdown);
      pane.session.mark_clean(markdown);
    }

    type_at(a.view, text_end(a.view), " edit-a");
    type_at(b.view, 1, "edit-b ");
    save(a);
    save(b);

    expect(disk).toEqual(["edit-b alpha edit-a\n"]);
  });

  it("keeps a peer dirty when the save baseline trails its live doc", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    const b = await start_pane(port, "alpha\n");
    type_at(a.view, text_end(a.view), " one");
    const written = a.session.get_markdown();
    type_at(b.view, text_end(b.view), " two");

    a.session.mark_clean(written);

    expect(b.session.is_dirty()).toBe(true);
  });

  it("undo in one pane reverts only that pane's edits", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    const b = await start_pane(port, "alpha\n");
    type_at(a.view, text_end(a.view), " from-a");
    type_at(b.view, 1, "from-b ");

    undo(a.view.state, a.view.dispatch);

    expect(a.session.get_markdown()).toBe("from-b alpha\n");
    expect_same_document(a, b);
  });

  it("undo never restores text the other pane deleted", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha beta\n");
    const b = await start_pane(port, "alpha beta\n");
    type_at(a.view, 7, "inserted ");
    const start = 1;
    const end = b.view.state.doc.textContent.length + 1;
    b.view.dispatch(b.view.state.tr.delete(start, end));

    undo(a.view.state, a.view.dispatch);

    expect(a.session.get_markdown()).not.toContain("alpha");
    expect(a.session.get_markdown()).not.toContain("beta");
    expect_same_document(a, b);
  });

  it("keeps the document and its unsaved edits when one pane closes", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    const b = await start_pane(port, "alpha\n");
    type_at(b.view, text_end(b.view), " unsaved");

    b.session.destroy();
    type_at(a.view, 1, "still ");

    expect(a.session.get_markdown()).toBe("still alpha unsaved\n");
    expect(a.session.is_dirty()).toBe(true);
  });

  it("stops sharing when a pane switches to another note, and readopts the live doc on return", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    const b = await start_pane(port, "alpha\n");

    switch_note(b.session, "other.md", "other\n");
    type_at(a.view, text_end(a.view), " while-away");
    expect(b.session.get_markdown()).toBe("other\n");
    expect(a.session.is_document_shared?.()).toBe(false);

    switch_note(b.session, "shared.md", "alpha\n");

    expect(b.session.get_markdown()).toBe("alpha while-away\n");
    type_at(b.view, 1, "back ");
    expect_same_document(a, b);
  });

  it("follows a rename in both panes", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    const b = await start_pane(port, "alpha\n");

    a.session.rename_buffer("shared.md", "renamed.md");
    b.session.rename_buffer("shared.md", "renamed.md");
    type_at(a.view, text_end(a.view), " after");

    expect(b.session.get_markdown()).toBe("alpha after\n");
  });

  it("detaches a deleted note so later edits stay local", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    const b = await start_pane(port, "alpha\n");

    b.session.close_buffer("shared.md");

    expect(a.session.is_document_shared?.()).toBe(false);
  });

  it("pushes a same-path reload (external change) into the peer and leaves both clean", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n\nbeta\n");
    const b = await start_pane(port, "alpha\n\nbeta\n");

    a.session.open_buffer({
      note_path: "shared.md",
      vault_id: null,
      initial_markdown: "alpha\n\nbeta from disk\n",
      restore_policy: "fresh",
    });

    expect(b.session.get_markdown()).toBe("alpha\n\nbeta from disk\n");
    expect(b.session.is_dirty()).toBe(false);
    expect_same_document(a, b);
  });

  it("applies set_markdown (delete-undo restore) to every pane", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n");
    const b = await start_pane(port, "alpha\n");

    a.session.set_markdown("restored\n");

    expect(b.session.get_markdown()).toBe("restored\n");
    expect_same_document(a, b);
  });

  it("leaves two different notes independent", async () => {
    const port = create_prosemirror_editor_port();
    const a = await start_pane(port, "alpha\n", "a.md");
    const b = await start_pane(port, "beta\n", "b.md");

    type_at(a.view, text_end(a.view), " edited");

    expect(b.session.get_markdown()).toBe("beta\n");
    expect(b.session.is_dirty()).toBe(false);
    expect(a.session.is_document_shared?.()).toBe(false);
  });
});
