/** @vitest-environment jsdom */
import { expect, it, vi } from "vitest";
import { Slice } from "prosemirror-model";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { pos_of, start_pane } from "../helpers/shared_note_sessions";

vi.mock("$lib/features/editor/domain/doc_diff", () => ({
  compute_doc_diff_replacement: () => ({ from: 1, to: 9, slice: Slice.empty }),
}));

const BEFORE = "---\na: 1\n---\n\none\n\ntwo\n";
const AFTER = "---\na: 1\nb: 2\n---\n\none\n\ntwo\n\nthree\n";

it.each(["apply_markdown_diff", "replace_doc_undoable"] as const)(
  "%s replaces the full document when the exact step does not fit",
  async (sync) => {
    const port = create_prosemirror_editor_port();
    const first = await start_pane(port, BEFORE);
    const second = await start_pane(port, BEFORE);

    first.session[sync]?.(AFTER);
    first.view.dispatch(
      first.view.state.tr.insertText("x", pos_of(first.view, "one")),
    );

    expect(first.session.get_markdown()).toBe(AFTER.replace("one", "xone"));
    expect(second.view.state.doc.eq(first.view.state.doc)).toBe(true);
    first.session.destroy();
    second.session.destroy();
  },
);
