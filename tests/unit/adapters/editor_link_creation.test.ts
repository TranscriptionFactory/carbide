/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NodeSelection, TextSelection } from "prosemirror-state";
import type { Node as ProseNode } from "prosemirror-model";
import { Transform } from "prosemirror-transform";
import type { EditorView } from "prosemirror-view";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import type { EditorSession } from "$lib/features/editor/ports";

const URL_TEXT = "https://example.com/a?b=1";

let root: HTMLElement;
let session: EditorSession;
let view: EditorView;

async function start(initial_markdown: string): Promise<void> {
  session = await create_prosemirror_editor_port().start_session({
    root,
    initial_markdown,
    note_path: "test.md",
    vault_id: null,
    syntax_reveal_enabled: true,
    events: {
      on_markdown_change: vi.fn(),
      on_dirty_state_change: vi.fn(),
      on_cursor_change: vi.fn(),
      on_selection_change: vi.fn(),
      on_wiki_suggest_query: vi.fn(),
    },
  });
  vi.runAllTimers();
  const session_view = session.get_view?.();
  if (!session_view) throw new Error("session has no view");
  view = session_view;
}

function position_of(text: string): number {
  let found = -1;
  view.state.doc.descendants((node, pos) => {
    const index = node.isText ? (node.text ?? "").indexOf(text) : -1;
    if (found < 0 && index >= 0) found = pos + index;
  });
  if (found < 0) throw new Error(`text not found: ${text}`);
  return found;
}

function select(from: number, to = from): void {
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, from, to)),
  );
}

function select_text(text: string): void {
  const from = position_of(text);
  select(from, from + text.length);
}

function caret_at_end(): void {
  select((view.state.doc.firstChild?.nodeSize ?? 0) - 1);
}

function type(text: string): void {
  for (const char of text) {
    const { from, to } = view.state.selection;
    const insert = () => view.state.tr.insertText(char, from, to);
    const handled = view.someProp("handleTextInput", (handler) =>
      handler(view, from, to, char, insert),
    );
    if (!handled) view.dispatch(insert());
  }
}

function press(key: string): void {
  view.dom.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
}

function paste(data: Record<string, string>): void {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      types: Object.keys(data),
      items: [],
      files: [],
      getData: (type: string) => data[type] ?? "",
    },
  });
  view.dom.dispatchEvent(event);
}

function links(): Array<{ text: string; href: string }> {
  const found: Array<{ text: string; href: string }> = [];
  view.state.doc.descendants((node) => {
    const mark = node.marks.find((m) => m.type.name === "link");
    if (mark && node.isText)
      found.push({ text: node.text ?? "", href: String(mark.attrs["href"]) });
  });
  return found;
}

function without_links(doc: ProseNode): unknown {
  return new Transform(doc)
    .removeMark(0, doc.content.size, doc.type.schema.marks.link)
    .doc.firstChild?.toJSON();
}

beforeEach(() => {
  vi.useFakeTimers();
  Range.prototype.getClientRects = () =>
    [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 1, 1);
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  session.destroy();
  root.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const INLINE_NODES: Array<[string, string]> = [
  ["inline math", "area $x^2$ see "],
  ["an inline image", "pic ![a](b.png) see "],
  ["a hard break", "one\\\ntwo "],
  ["an HTML break", "one<br>two "],
  ["a footnote reference", "one[^1] two "],
];

const FOOTNOTE = "\n\n[^1]: detail\n";

function note(first_block: string): string {
  return first_block.includes("[^1]")
    ? `${first_block}${FOOTNOTE}`
    : `${first_block}\n`;
}

function first_block(): string {
  return session.get_markdown().split("\n\n[^1]:")[0]?.trimEnd() ?? "";
}

describe("a link typed beside an inline node", () => {
  it.each(INLINE_NODES)("converts [[Note]] after %s", async (_name, source) => {
    await start(note(`${source}end`));
    const before = first_block();
    caret_at_end();
    type(" [[Note]]");

    expect(links()).toEqual([{ text: "Note", href: "Note.md" }]);
    expect(first_block()).toBe(`${before} [[Note]]`);
  });

  it.each(INLINE_NODES)(
    "converts [text](url) after %s",
    async (_name, source) => {
      await start(note(`${source}end`));
      caret_at_end();
      type(` [docs](${URL_TEXT})`);

      expect(links()).toEqual([{ text: "docs", href: URL_TEXT }]);
      expect(session.get_markdown()).toContain(`[docs](${URL_TEXT})`);
    },
  );

  it.each(INLINE_NODES)("converts [[Note]] before %s", async (_n, source) => {
    await start(note(`start ${source}end`));
    const before = session.get_markdown();
    select(1);
    type("[[Note]]");

    expect(links()).toEqual([{ text: "Note", href: "Note.md" }]);
    expect(session.get_markdown()).toBe(`[[Note]]${before}`);
  });

  it.each(INLINE_NODES)(
    "converts an accepted note suggestion after %s",
    async (_name, source) => {
      await start(note(`${source}end`));
      const before = first_block();
      caret_at_end();
      type(" [[No");
      session.set_wiki_suggestions?.([
        { title: "Note", path: "Note.md", kind: "existing" },
      ]);
      press("Enter");

      expect(links()).toEqual([{ text: "Note", href: "Note.md" }]);
      expect(first_block()).toBe(`${before} [[Note]]`);
    },
  );

  it("converts [text](url) typed in a plain paragraph", async () => {
    await start("see\n");
    caret_at_end();
    type(` [docs](${URL_TEXT})`);

    expect(session.get_markdown()).toBe(`see [docs](${URL_TEXT})\n`);
  });

  it("keeps a hard break that sits in the link text", async () => {
    await start("one\\\ntwo\n");
    view.dispatch(view.state.tr.insertText("[", 1));
    caret_at_end();
    type("](x)");

    expect(links()).toEqual([]);
    expect(view.state.doc.firstChild?.childCount).toBe(3);
  });

  it("converts stored wiki links beside math when the note opens", async () => {
    const source = "[[One]] $x$ [[Two]]\n";
    await start(source);

    expect(links().map((link) => link.text)).toEqual(["One", "Two"]);
    expect(session.get_markdown()).toBe(source);
    expect(session.is_dirty()).toBe(false);
  });

  it("keeps an inline node that sits between the brackets", async () => {
    await start("a $x$ b\n");
    view.dispatch(view.state.tr.insertText("[[", 1));
    caret_at_end();
    type("]]");

    expect(links()).toEqual([]);
    expect(session.get_markdown()).toContain("$x$");
  });
});

describe("inline code that shows a link", () => {
  it.each([["plain text", "one "], ...INLINE_NODES])(
    "stays code when text is typed after it, beside %s",
    async (_name, source) => {
      await start(note(`${source}\`[text](url)\` end`));
      const before = first_block();
      caret_at_end();
      type("s");

      expect(links()).toEqual([]);
      expect(first_block()).toBe(`${before}s`);
    },
  );

  it("does not block a link that is typed after it", async () => {
    await start("`[text](url)` see\n");
    caret_at_end();
    type(" [docs](x.md)");

    expect(links()).toEqual([{ text: "docs", href: "x.md" }]);
    expect(session.get_markdown()).toBe("`[text](url)` see [docs](x.md)\n");
  });

  it("still converts a link with code in its text", async () => {
    await start("`text` end\n");
    view.dispatch(view.state.tr.insertText("[", 1).removeMark(1, 2));
    select(position_of(" end"));
    view.dispatch(view.state.tr.setStoredMarks([]));
    type("](x.md)");

    expect(links()).toEqual([{ text: "text", href: "x.md" }]);
  });
});

describe("a URL pasted over selected text", () => {
  it("links the text and puts the caret after it", async () => {
    await start("read the docs now\n");
    select_text("docs");
    paste({ "text/plain": URL_TEXT });

    expect(session.get_markdown()).toBe(`read the [docs](${URL_TEXT}) now\n`);
    expect(view.state.selection.empty).toBe(true);
    type("!");
    expect(session.get_markdown()).toBe(`read the [docs](${URL_TEXT})! now\n`);
  });

  it("replaces the target of a link that is already there", async () => {
    await start("read the [docs](old.md) now\n");
    select_text("docs");
    paste({ "text/plain": URL_TEXT });

    expect(session.get_markdown()).toBe(`read the [docs](${URL_TEXT}) now\n`);
  });

  it("keeps formatting inside the selection", async () => {
    await start("read **the** docs now\n");
    select(1, position_of(" now"));
    paste({ "text/plain": URL_TEXT });

    expect(session.get_markdown()).toBe(
      `[read **the** docs](${URL_TEXT}) now\n`,
    );
  });

  it("links the text when the browser copied HTML with the URL", async () => {
    await start("read the docs now\n");
    select_text("docs");
    paste({
      "text/plain": URL_TEXT,
      "text/html": `<a href="${URL_TEXT}">Example</a>`,
    });

    expect(links()).toEqual([{ text: "docs", href: URL_TEXT }]);
  });

  it("links the text when the URL was copied in the editor", async () => {
    const url = "https://example.com/a";
    await start(`docs\n\n<${url}>\n`);
    select_text(url);
    const { text, dom } = view.serializeForClipboard(
      view.state.selection.content(),
    );
    select_text("docs");
    paste({ "text/plain": text, "text/html": dom.innerHTML });

    expect(links()[0]).toEqual({ text: "docs", href: url });
  });

  it("links the text when only the clipboard API gives the URL", async () => {
    vi.stubGlobal("navigator", {
      clipboard: { readText: () => Promise.resolve(URL_TEXT) },
    });
    await start("read the docs now\n");
    select_text("docs");
    paste({});
    await vi.runAllTimersAsync();

    expect(session.get_markdown()).toBe(`read the [docs](${URL_TEXT}) now\n`);
  });

  const OLD_URL = "https://old.example/a";

  it.each([
    ["plain text", { "text/plain": URL_TEXT }],
    [
      "HTML from a browser",
      {
        "text/plain": URL_TEXT,
        "text/html": `<a href="${URL_TEXT}">Example</a>`,
      },
    ],
    ["an autolink", { "text/plain": `<${URL_TEXT}>` }],
  ])("replaces a selected URL, from %s", async (_name, data) => {
    await start(`see ${OLD_URL} now\n`);
    select_text(OLD_URL);
    paste(data);

    expect(links()).toEqual([{ text: URL_TEXT, href: URL_TEXT }]);
    expect(view.state.doc.textContent).toBe(`see ${URL_TEXT} now`);
    expect(view.state.selection.from).toBe(position_of(" now"));
    const saved = session.get_markdown();
    expect(serialize_markdown(parse_markdown(saved))).toBe(saved);
  });

  it("replaces a selected URL when only the clipboard API gives the new one", async () => {
    vi.stubGlobal("navigator", {
      clipboard: { readText: () => Promise.resolve(URL_TEXT) },
    });
    await start(`see ${OLD_URL} now\n`);
    select_text(OLD_URL);
    paste({});
    await vi.runAllTimersAsync();

    expect(links()).toEqual([{ text: URL_TEXT, href: URL_TEXT }]);
  });

  it("links a selection that holds more than a URL", async () => {
    await start(`see ${OLD_URL} now\n`);
    select(1, 5 + OLD_URL.length);
    paste({ "text/plain": URL_TEXT });

    expect(view.state.doc.textContent).toBe(`see ${OLD_URL} now`);
    expect(new Set(links().map(({ href }) => href))).toEqual(
      new Set([URL_TEXT]),
    );
  });

  it.each([
    ["a footnote reference", `<${OLD_URL}>[^1]`],
    ["an image", `<${OLD_URL}>![x](b.png)`],
    ["inline math", `<${OLD_URL}>$x^2$`],
    ["a hard break and a second URL", `<${OLD_URL}>\\\n<https://b.example>`],
    ["a space after it", `${OLD_URL} `],
    ["a space before it", ` ${OLD_URL}`],
  ])(
    "keeps all of a selection that holds a URL and %s",
    async (_name, selected) => {
      await start(note(`see ${selected} now`));
      const before = view.state.doc;
      const block_end = (before.firstChild?.nodeSize ?? 0) - 1;
      select(5, block_end - " now".length);
      paste({ "text/plain": URL_TEXT });

      expect(without_links(view.state.doc)).toEqual(without_links(before));
      expect(new Set(links().map(({ href }) => href))).toEqual(
        new Set([URL_TEXT]),
      );
      const saved = session.get_markdown();
      expect(serialize_markdown(parse_markdown(saved))).toBe(saved);
    },
  );

  it("inserts the URL as a link when nothing is selected", async () => {
    await start("read \n");
    caret_at_end();
    paste({ "text/plain": URL_TEXT });

    expect(links()).toEqual([{ text: URL_TEXT, href: URL_TEXT }]);
  });

  it("replaces a selection that covers two blocks", async () => {
    await start("one\n\ntwo\n");
    select(1, view.state.doc.content.size - 1);
    paste({ "text/plain": URL_TEXT });

    expect(links()).toEqual([{ text: URL_TEXT, href: URL_TEXT }]);
  });

  it("replaces a selected image", async () => {
    await start("a ![x](b.png) c\n");
    view.dispatch(
      view.state.tr.setSelection(NodeSelection.create(view.state.doc, 3)),
    );
    paste({ "text/plain": URL_TEXT });

    expect(links()).toEqual([{ text: URL_TEXT, href: URL_TEXT }]);
  });

  it("replaces the text when the clipboard holds more than a URL", async () => {
    await start("read the docs now\n");
    select_text("docs");
    paste({
      "text/plain": `see ${URL_TEXT}`,
      "text/html": `<p>see ${URL_TEXT}</p>`,
    });

    expect(session.get_markdown()).not.toContain("docs");
  });
});

describe("[[ typed over selected text", () => {
  it("wraps the text and links it when the caret leaves", async () => {
    await start("one two\n");
    select_text("one");
    type("[[");

    expect(view.state.doc.textContent).toBe("[[one]] two");
    expect(view.state.selection.from).toBe(position_of("]]"));
    caret_at_end();
    expect(links()).toEqual([{ text: "one", href: "one.md" }]);
    expect(session.get_markdown()).toBe("[[one]] two\n");
  });

  it("offers note suggestions for the text", async () => {
    await start("one two\n");
    select_text("one");
    type("[[");
    session.set_wiki_suggestions?.([
      { title: "One", path: "notes/one.md", kind: "existing" },
    ]);
    press("Enter");

    expect(session.get_markdown()).toBe("[[notes/one]] two\n");
    expect(links()[0]?.href).toBe("notes/one.md");
  });

  it("finishes [text](url) from a wrapped selection", async () => {
    await start("one two\n");
    select_text("one");
    type(`[](${URL_TEXT})`);

    expect(session.get_markdown()).toBe(`[one](${URL_TEXT}) two\n`);
  });

  it("does not wrap again after the caret moved away and back", async () => {
    await start("one two\n");
    select_text("one");
    type("[");
    const caret = view.state.selection.from;
    caret_at_end();
    select(caret);
    type("[");

    expect(view.state.doc.textContent).toBe("[one[] two");
  });
});
