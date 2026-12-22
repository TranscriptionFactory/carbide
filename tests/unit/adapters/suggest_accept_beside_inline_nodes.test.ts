/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { EditorState, TextSelection } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import {
  create_tag_suggest_prose_plugin,
  set_tag_suggestions,
} from "$lib/features/editor/adapters/tag_suggest_plugin";

let view: EditorView;

afterEach(() => {
  view.destroy();
});

describe("accepting a tag suggestion beside an inline node", () => {
  it.each([
    ["an image", "pic ![a](b.png) see"],
    ["inline math", "area $x^2$ see"],
    ["a hard break", "one\\\ntwo"],
    ["plain text", "one two"],
  ])("replaces only the typed tag after %s", (_name, source) => {
    const doc = parse_markdown(`${source}\n`);
    view = new EditorView(document.createElement("div"), {
      state: EditorState.create({
        doc,
        selection: TextSelection.create(doc, doc.content.size - 1),
        plugins: [
          create_tag_suggest_prose_plugin({
            on_query: vi.fn(),
            on_dismiss: vi.fn(),
          }),
        ],
      }),
    });

    view.dispatch(view.state.tr.insertText(" #pro"));
    set_tag_suggestions(view, [{ tag: "project", count: 1, promoted: false }]);
    view.dom.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(serialize_markdown(view.state.doc).trimEnd()).toBe(
      `${source} #project`,
    );
  });
});
