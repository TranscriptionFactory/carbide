/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { TextSelection } from "prosemirror-state";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import { start_pane, type PaneSession } from "../helpers/shared_note_sessions";

const BODY = "hello x\n\n- one\n- two\n\nlast\n";
const NOTE = `---\na: 1\nc: 3\n---\n\n${BODY}`;
const BARE = BODY;

const CHANGES: [string, string, string][] = [
  ["adds a property", NOTE, `---\na: 1\nc: 3\nb: 2\n---\n\n${BODY}`],
  ["adds a first line", NOTE, `---\nb: 2\na: 1\nc: 3\n---\n\n${BODY}`],
  ["changes a property", NOTE, `---\na: 1\nc: 4\n---\n\n${BODY}`],
  ["removes a property", NOTE, `---\na: 1\n---\n\n${BODY}`],
  ["removes the frontmatter", NOTE, BARE],
  ["adds the first frontmatter", BARE, NOTE],
  ["changes only the body", NOTE, NOTE.replace("hello", "goodbye")],
  ["changes the frontmatter and the end", NOTE, "---\na: 9\n---\n\nother\n"],
  ["nests a list item", "- one\n- two\n\nz\n", "- one\n  - two\n\nz\n"],
  ["lifts a list item", "- one\n  - two\n\nz\n", "- one\n- two\n\nz\n"],
  ["makes a quote", "a\n\nb\n\nz\n", "> a\n>\n> b\n\nz\n"],
  ["makes a list of text", "a\n\nb\n\nz\n", "- a\n- b\n\nz\n"],
  ["splits code", "```\na\nb\n```\n\nz\n", "```\na\n```\n\nb\n\nz\n"],
  ["makes a quote a callout", "> a\n> b\n\nz\n", "> [!tip] a\n> b\n\nz\n"],
  [
    "adds a table row",
    "| a | b |\n| --- | --- |\n| c | d |\n\nz\n",
    "| a | b |\n| --- | --- |\n| c | d |\n| e | f |\n\nz\n",
  ],
  ["empties the note", NOTE, ""],
];

const panes: PaneSession[] = [];

afterEach(() => {
  for (const pane of panes.splice(0)) pane.session.destroy();
  document.body.innerHTML = "";
});

async function open_panes(markdown: string, count: number) {
  const port = create_prosemirror_editor_port();
  for (let i = 0; i < count; i++) panes.push(await start_pane(port, markdown));
  const [first, second] = panes;
  if (!first) throw new Error("shared.md: no pane");
  return { first, second: second ?? first };
}

// The first edit makes the editor add an empty paragraph at the end.
function edit_visually({ view }: PaneSession) {
  view.dispatch(view.state.tr.insertText("!", text_start(view)));
  view.dispatch(view.state.tr.delete(text_start(view), text_start(view) + 1));
}

function text_start(view: PaneSession["view"]): number {
  let start = -1;
  view.state.doc.descendants((node, pos, parent) => {
    if (start < 0 && node.isText && parent?.type.name !== "frontmatter") {
      start = pos;
    }
  });
  return start;
}

function saved_by({ view }: PaneSession): string {
  view.state.doc.check();
  return serialize_markdown(view.state.doc);
}

const canonical = (markdown: string) =>
  serialize_markdown(parse_markdown(markdown));

describe("a source edit reaches the visual document", () => {
  it.each(CHANGES)("%s in a split view", async (_name, before, after) => {
    const { first } = await open_panes(before, 1);
    edit_visually(first);

    first.session.apply_markdown_diff?.(after);

    expect(saved_by(first)).toBe(canonical(after));
    expect(first.session.get_markdown()).toBe(after);
  });

  it.each(CHANGES)("%s in a second pane", async (_name, before, after) => {
    const { first, second } = await open_panes(before, 2);
    edit_visually(first);

    first.session.apply_markdown_diff?.(after);

    expect(saved_by(second)).toBe(canonical(after));
    expect(second.view.state.doc.eq(first.view.state.doc)).toBe(true);
  });

  it.each(CHANGES)(
    "%s in a second pane after a reload",
    async (_name, before, after) => {
      const { first, second } = await open_panes(before, 2);
      edit_visually(second);

      first.session.open_buffer({
        note_path: "shared.md",
        vault_id: null,
        initial_markdown: after,
        restore_policy: "fresh",
      });

      expect(saved_by(second)).toBe(canonical(after));
      expect(second.view.state.doc.eq(first.view.state.doc)).toBe(true);
    },
  );
});

describe("the cursor in the other pane", () => {
  it.each(CHANGES.slice(0, 6))("stays when a change %s", async (...change) => {
    const [, before, after] = change;
    const { first, second } = await open_panes(before, 2);
    edit_visually(first);
    const { state } = second.view;
    state.doc.descendants((node, pos) => {
      if (node.text !== "last") return;
      const selection = TextSelection.create(state.doc, pos + 2);
      second.view.dispatch(state.tr.setSelection(selection));
    });

    first.session.apply_markdown_diff?.(after);

    const { $from } = second.view.state.selection;
    expect($from.parent.textContent).toBe("last");
    expect($from.parentOffset).toBe(2);
  });

  it("stays when a list above it changes its levels", async () => {
    const { first, second } = await open_panes("- one\n- two\n\nlast\n", 2);
    edit_visually(first);
    const { state } = second.view;
    second.view.dispatch(state.tr.setSelection(TextSelection.atEnd(state.doc)));
    const before = second.view.state.selection.$from.parent.textContent;

    first.session.apply_markdown_diff?.("- one\n  - two\n\nlast\n");

    expect(second.view.state.selection.$from.parent.textContent).toBe(before);
  });
});
