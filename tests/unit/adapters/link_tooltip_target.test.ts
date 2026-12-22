/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EditorState } from "prosemirror-state";
import { EditorView } from "prosemirror-view";
import { create_link_tooltip_prose_plugin } from "$lib/features/editor/adapters/link_tooltip_plugin";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import { schema } from "$lib/features/editor/adapters/schema";

let view: EditorView;

function mount(markdown: string): void {
  const place = document.createElement("div");
  document.body.appendChild(place);
  view = new EditorView(place, {
    state: EditorState.create({
      doc: parse_markdown(markdown),
      plugins: [create_link_tooltip_prose_plugin(schema.marks.link)],
    }),
  });
  vi.spyOn(view, "hasFocus").mockReturnValue(true);
  vi.spyOn(view, "coordsAtPos").mockReturnValue({
    left: 0,
    right: 1,
    top: 0,
    bottom: 1,
  });
}

function hover(text: string, edge: "start" | "end" = "start"): void {
  let pos = -1;
  view.state.doc.descendants((node, node_pos) => {
    if (node.text === text) pos = node_pos;
  });
  const { node } = view.domAtPos(pos + 1);
  const target = node instanceof Element ? node : node.parentElement;
  vi.spyOn(view, "posAtCoords").mockReturnValue({
    pos: edge === "start" ? pos : pos + text.length,
    inside: -1,
  });
  target?.dispatchEvent(new MouseEvent("mousemove", { bubbles: true }));
  vi.advanceTimersByTime(60);
}

function element<T extends HTMLElement>(selector: string): T {
  const found = document.querySelector<T>(selector);
  if (!found) throw new Error(`missing element: ${selector}`);
  return found;
}

function click(selector: string): void {
  element(selector).click();
}

function inputs(): HTMLInputElement[] {
  return [
    ...document.querySelectorAll<HTMLInputElement>(".link-edit .input-area"),
  ];
}

function edit(fields: { text?: string; href?: string }): void {
  click(".link-edit-button");
  const [text_input, href_input] = inputs();
  if (!text_input || !href_input) throw new Error("missing inputs");
  if (fields.text !== undefined) text_input.value = fields.text;
  if (fields.href !== undefined) href_input.value = fields.href;
  click(".confirm");
}

function markdown(): string {
  return serialize_markdown(view.state.doc).trimEnd();
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  view.destroy();
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("the link card acts on the link under the pointer", () => {
  const TWICE = "[one](x.md) and [two](x.md)";

  it("removes the second of two links with the same target", () => {
    mount(TWICE);
    hover("two");
    click(".link-remove-button");
    expect(markdown()).toBe("[one](x.md) and two");
  });

  it("edits the second of two links with the same target", () => {
    mount(TWICE);
    hover("two");
    edit({ href: "y.md" });
    expect(markdown()).toBe("[one](x.md) and [two](y.md)");
  });

  it("still edits the first of two links with the same target", () => {
    mount(TWICE);
    hover("one");
    edit({ text: "uno" });
    expect(markdown()).toBe("[uno](x.md) and [two](x.md)");
  });

  it.each(["a ", "bold", " z"])(
    "retargets the full link from its %j part",
    (part) => {
      mount("see [a **bold** z](x.md) end");
      hover(part);
      edit({ href: "y.md" });
      expect(markdown()).toBe("see [a **bold** z](y.md) end");
    },
  );

  it("shows the full text of a partly bold link", () => {
    mount("see [a **bold** z](x.md) end");
    hover("bold");
    click(".link-edit-button");
    expect(inputs()[0]?.value).toBe("a bold z");
  });

  it("uses the hovered link at the edge of an adjacent link", () => {
    mount("[one](x.md)[two](y.md)");
    hover("one", "end");
    click(".link-remove-button");
    expect(markdown()).toBe("one[two](y.md)");
  });

  it("keeps an image inside the link when the target changes", () => {
    mount("[![i](i.png) text](x.md)");
    hover(" text");
    click(".link-edit-button");
    expect(inputs()[0]?.disabled).toBe(true);
    edit({ href: "y.md" });
    expect(markdown()).toBe("[![i](i.png) text](y.md)");
  });

  it("lets the text of a later plain link be edited", () => {
    mount("[![i](i.png) text](x.md) and [two](z.md)");
    hover(" text");
    click(".link-edit-button");
    element(".link-edit .input-area:not([disabled])").dispatchEvent(
      new KeyboardEvent("keydown", { key: "Escape" }),
    );
    hover("two");
    edit({ text: "deux" });
    expect(markdown()).toBe("[![i](i.png) text](x.md) and [deux](z.md)");
  });

  it("closes when the document changes under it", () => {
    mount("see [one](x.md) end");
    hover("one");
    view.dispatch(view.state.tr.insertText("hello ", 1));
    click(".link-remove-button");
    expect(markdown()).toBe("hello see [one](x.md) end");
  });
});
