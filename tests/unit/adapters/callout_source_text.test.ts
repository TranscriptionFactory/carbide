/** @vitest-environment jsdom */
import { afterEach, describe, expect, it } from "vitest";
import { DOMParser, DOMSerializer } from "prosemirror-model";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import { schema } from "$lib/features/editor/adapters/schema";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function open(markdown: string) {
  session = await start_typed_session(markdown);
  return session;
}

function callout_dom(editor: TypedEditorSession): HTMLElement {
  const dom = editor.view.dom.querySelector<HTMLElement>("[data-callout]");
  if (!dom) throw new Error("note.md: no callout in the view");
  return dom;
}

function click(editor: TypedEditorSession, title: string) {
  callout_dom(editor)
    .querySelector<HTMLElement>(".callout-block__icon")
    ?.click();
  callout_dom(editor)
    .querySelector<HTMLElement>(`.callout-block__menu [title="${title}"]`)
    ?.click();
}

function static_dom(markdown: string): HTMLElement {
  const host = document.createElement("div");
  host.appendChild(
    DOMSerializer.fromSchema(schema).serializeFragment(
      parse_markdown(markdown).content,
    ),
  );
  return host;
}

const HEADS = [
  "[!recipe] Soup",
  "[!recipe]",
  "[!Recipe]- Soup",
  "[!my recipe]+",
  "[!NOTE]",
  "[!Warning] Hot",
  "[!note|right]",
  "[!note|wide right] x",
  "[!recipe|right]- x",
  "[!note|RED] x",
  "[!note|]",
  "[!note|a|b] x",
];

describe("a callout that the user wrote", () => {
  it.each(HEADS)("%s is the same after a load and a save", (head) => {
    const note = `> ${head}\n> body\n`;

    expect(serialize_markdown(parse_markdown(note))).toBe(note);
  });

  it.each(HEADS)("%s is the same after an edit elsewhere", async (head) => {
    const callout = `> ${head}\n> body\n>\n> - item\n`;
    const editor = await open(`top\n\n${callout}\nend\n`);
    editor.cursor_after("top");

    editor.type(" x");

    expect(editor.markdown()).toBe(`top x\n\n${callout}\nend\n`);
  });

  it.each(HEADS)("%s is the same after a copy and a paste", (head) => {
    const note = `> ${head}\n> body\n`;
    const pasted = DOMParser.fromSchema(schema).parse(static_dom(note));

    expect(serialize_markdown(pasted)).toBe(note);
  });
});

describe("the view of a callout with an unknown type or metadata", () => {
  it.each([
    ["[!recipe]", "note"],
    ["[!NOTE]", "note"],
    ["[!Caution]", "warning"],
  ])("%s has the %s style", async (head, style) => {
    const editor = await open(`> ${head}\n> body\n`);

    expect(callout_dom(editor).className).toBe(
      `callout-block callout-block--${style}`,
    );
    expect(static_dom(`> ${head}\n> body\n`).firstElementChild?.className).toBe(
      `callout-block callout-block--${style}`,
    );
  });

  it.each(["right", "red;background:url(x)"])(
    "|%s gives no color",
    async (metadata) => {
      const note = `> [!note|${metadata}]\n> body\n`;
      const editor = await open(note);

      expect(callout_dom(editor).getAttribute("style")).toBeNull();
      expect(
        static_dom(note).firstElementChild?.getAttribute("style"),
      ).toBeNull();
    },
  );

  it("|RED gives the red color", async () => {
    const editor = await open("> [!note|RED]\n> body\n");

    expect(callout_dom(editor).style.getPropertyValue("--callout-color")).toBe(
      "red",
    );
  });

  it("a type with a quote mark makes no attribute", async () => {
    const note = '> [!x" onclick="y]\n> body\n';
    const editor = await open(note);

    expect(callout_dom(editor).hasAttribute("onclick")).toBe(false);
    expect(static_dom(note).querySelector("[onclick]")).toBeNull();
    expect(editor.markdown()).toBe(note);
  });
});

describe("the callout menu", () => {
  it("a new type replaces the unknown type and keeps the metadata", async () => {
    const editor = await open("> [!recipe|right] Soup\n> body\n");

    click(editor, "tip");

    expect(editor.markdown()).toBe("> [!tip|right] Soup\n> body\n");
  });

  it("a new color replaces the metadata and keeps the type", async () => {
    const editor = await open("> [!recipe|right] Soup\n> body\n");

    click(editor, "red");

    expect(editor.markdown()).toBe("> [!recipe|red] Soup\n> body\n");
  });

  it("marks the note type and the written color as active", async () => {
    const editor = await open("> [!NOTE|RED] x\n> body\n");
    click(editor, "");

    const active = callout_dom(editor).querySelectorAll<HTMLElement>(
      ".callout-block__menu-type--active, .callout-block__menu-swatch--active",
    );
    expect([...active].map((el) => el.title)).toEqual(["note", "red"]);
  });
});

describe("a callout title with a line break", () => {
  it.each(["\n", "hardbreak"])("saves on one line (%j)", (kind) => {
    const line_break =
      kind === "\n" ? schema.text("\n") : schema.nodes.hardbreak.create();
    const doc = schema.nodes.doc.create(null, [
      schema.nodes.callout.create(null, [
        schema.nodes.callout_title.create(null, [
          schema.text("one"),
          line_break,
          schema.text("two"),
        ]),
        schema.nodes.callout_body.create(null, [
          schema.nodes.paragraph.create(null, schema.text("three")),
        ]),
      ]),
    ]);

    expect(serialize_markdown(doc)).toBe("> [!note] one two\n> three\n");
  });
});
