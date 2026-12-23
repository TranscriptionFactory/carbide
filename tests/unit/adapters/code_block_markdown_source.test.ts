/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { EditorState, TextSelection } from "prosemirror-state";
import type { Transaction } from "prosemirror-state";
import type { Node as PmNode } from "prosemirror-model";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import {
  batch_turn_into,
  create_turn_into_command,
  turn_into_at,
} from "$lib/features/editor/adapters/block_transforms";
import { toggle_format } from "$lib/features/editor/adapters/formatting_toolbar_commands";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

const LINES = [
  ["a link", "buy at [the shop](https://shop.example/a_b) now"],
  ["a titled link", '[shop](https://shop.example "Title")'],
  ["a wiki link", "see [[Shop]] and [[Shop|the shop]]"],
  ["bold and italic", "buy **milk** and *eggs*"],
  ["strikethrough and highlight", "~~old~~ and ==new=="],
  ["inline code", "run `a_b * c` now"],
  ["a bold link", "**[shop](https://shop.example)**"],
  ["math and an image", "**x** $y^2$ ![cat](a.png)"],
  ["punctuation next to bold", "**a_b** c_d * e [f]"],
  ["plain punctuation", "a_b * c [d] <e>"],
];

type Runner = {
  name: string;
  run: (doc: PmNode) => PmNode;
};

function apply(
  doc: PmNode,
  command: (state: EditorState, dispatch: (tr: Transaction) => void) => unknown,
): PmNode {
  let state = EditorState.create({
    doc,
    selection: TextSelection.atStart(doc),
  });
  command(state, (tr) => {
    state = state.apply(tr);
  });
  return state.doc;
}

const TURN_INTO: Runner[] = [
  {
    name: "Turn Into at the cursor",
    run: (doc) => apply(doc, create_turn_into_command("code_block")),
  },
  {
    name: "Turn Into on a block",
    run: (doc) =>
      apply(doc, (state, dispatch) =>
        turn_into_at("code_block", undefined, 0, state, dispatch),
      ),
  },
  {
    name: "Turn Into on selected blocks",
    run: (doc) =>
      apply(doc, (state, dispatch) =>
        batch_turn_into("code_block", undefined, new Set([0]), state, dispatch),
      ),
  },
];

describe.each(TURN_INTO)("$name > Code Block", ({ run }) => {
  it.each(LINES)("keeps %s as Markdown source", (_name, line) => {
    const block = run(parse_markdown(`${line}\n`)).firstChild;

    expect(block?.type.name).toBe("code_block");
    expect(block?.textContent).toBe(line);
  });

  it("keeps each list item on its own line, with its link", () => {
    const doc = run(
      parse_markdown("- one [a](https://a.example)\n- **two**\n"),
    );

    expect(doc.firstChild?.textContent).toBe(
      "one [a](https://a.example)\n**two**",
    );
  });

  it("keeps each paragraph of a quote on its own line", () => {
    const doc = run(parse_markdown("> one\n>\n> [[Two]]\n"));

    expect(doc.firstChild?.textContent).toBe("one\n[[Two]]");
  });

  it("keeps a math block in a quote", () => {
    const doc = run(parse_markdown("> one\n>\n> $$\n> x^2\n> $$\n"));

    expect(doc.firstChild?.textContent).toBe("one\n$$\nx^2\n$$");
  });
});

describe("in the editor", () => {
  async function open(markdown: string) {
    session = await start_typed_session(markdown);
    session.cursor_at_start();
    return session;
  }

  it.each(LINES)("/code keeps %s", async (_name, line) => {
    const editor = await open(`${line}\n`);

    editor.type("/code");
    editor.press("Enter");

    expect(editor.view.state.doc.firstChild?.type.name).toBe("code_block");
    expect(editor.view.state.doc.firstChild?.textContent).toBe(line);
  });

  it.each(LINES)("the fence picker keeps %s", async (_name, line) => {
    const editor = await open(`${line}\n`);

    editor.type("```js");
    editor.press("Enter");

    expect(editor.view.state.doc.firstChild?.type.name).toBe("code_block");
    expect(editor.view.state.doc.firstChild?.textContent).toBe(line);
  });

  it.each(LINES)("the toolbar button keeps %s", async (_name, line) => {
    const editor = await open(`${line}\n`);

    expect(toggle_format("code_block", editor.view)).toBe(true);

    expect(editor.view.state.doc.firstChild?.type.name).toBe("code_block");
    expect(editor.view.state.doc.firstChild?.textContent).toBe(line);
  });

  it("the toolbar button converts each selected paragraph", async () => {
    const editor = await open("one [a](https://a.example)\n\n**two**\n");
    editor.view.dispatch(
      editor.view.state.tr.setSelection(
        TextSelection.create(editor.view.state.doc, 2, 12),
      ),
    );

    toggle_format("code_block", editor.view);

    expect(editor.markdown()).toBe(
      "```\none [a](https://a.example)\n```\n\n```\n**two**\n```\n",
    );
  });

  it("undo gives the link back", async () => {
    const line = "buy at [the shop](https://shop.example) now\n";
    const editor = await open(line);

    toggle_format("code_block", editor.view);
    editor.press("z", { ctrlKey: true });

    expect(editor.markdown()).toBe(line);
  });

  it("the saved block is stable Markdown", async () => {
    const editor = await open("buy at [shop](https://shop.example) **now**\n");

    toggle_format("code_block", editor.view);
    const saved = editor.markdown();

    expect(serialize_markdown(parse_markdown(saved))).toBe(saved);
  });
});
