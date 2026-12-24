/** @vitest-environment jsdom */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

const NOTE = "one ![cat](a.png) two\n";

let editor: TypedEditorSession | null = null;
const on_action = vi.fn();

beforeAll(() => {
  Element.prototype.scrollIntoView = () => {};
  Element.prototype.getAnimations = () => [];
  globalThis.ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

afterEach(async () => {
  editor?.destroy();
  editor = null;
  on_action.mockReset();
  vi.restoreAllMocks();
  await settle();
  document.body.innerHTML = "";
});

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 60));
}

function image_positions(session: TypedEditorSession): number[] {
  const positions: number[] = [];
  session.view.state.doc.descendants((node, pos) => {
    if (["image", "image-block"].includes(node.type.name)) positions.push(pos);
  });
  return positions;
}

async function open_menu(
  markdown: string,
  index = 0,
  right_half = false,
  is_editable = true,
) {
  const session = await start_typed_session(markdown, {
    on_image_menu_action: on_action,
  });
  editor = session;
  if (!is_editable) session.view.setProps({ editable: () => false });
  const pos = image_positions(session)[index];
  const img = session.view.dom.querySelectorAll(
    "img:not(.ProseMirror-separator)",
  )[index];
  if (pos === undefined || !img) throw new Error(`no image ${String(index)}`);
  session.view.posAtCoords = () => ({
    pos: right_half ? pos + 1 : pos,
    inside: pos,
  });
  img.dispatchEvent(
    new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
      button: 2,
      clientX: 40,
      clientY: 50,
    }),
  );
  await settle();
  return session;
}

function menu_items(): HTMLElement[] {
  return Array.from(
    document.body.querySelectorAll<HTMLElement>('[role="menuitem"]'),
  );
}

function item_labels(): string[] {
  return menu_items().map((item) => item.textContent?.trim() ?? "");
}

async function choose(label: string) {
  const item = menu_items().find(
    (candidate) => candidate.textContent?.trim() === label,
  );
  if (!item) throw new Error(`the image menu has no item "${label}"`);
  item.dispatchEvent(
    new PointerEvent("pointerup", { bubbles: true, cancelable: true }),
  );
  item.click();
  await settle();
}

async function open_resize_menu() {
  const trigger = menu_items().find((item) =>
    item.textContent?.includes("Resize"),
  );
  if (!trigger) throw new Error('the image menu has no item "Resize"');
  trigger.click();
  await settle();
}

function alt_input(): HTMLInputElement {
  const input = document.body.querySelector<HTMLInputElement>(
    '[data-testid="image-alt-input"]',
  );
  if (!input) throw new Error("the alt text editor is not open");
  return input;
}

function has_alt_editor(): boolean {
  return (
    document.body.querySelector('[data-testid="image-alt-editor"]') !== null
  );
}

function fill_alt(value: string) {
  const input = alt_input();
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

async function press_in_alt(key: string) {
  alt_input().dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
  await settle();
}

function press_mouse_on(element: Element, button = 0) {
  element.dispatchEvent(
    new MouseEvent("mousedown", { bubbles: true, cancelable: true, button }),
  );
}

describe("the image menu", () => {
  it("shows the items that work for a local image", async () => {
    await open_menu(NOTE);

    expect(item_labels()).toEqual([
      "Edit Alt Text",
      "Resize",
      "Copy Image URL",
      "Delete Image",
    ]);
  });

  it("shows no item that changes the note when the note is read-only", async () => {
    await open_menu(NOTE, 0, false, false);

    expect(item_labels()).toEqual(["Copy Image URL"]);
  });

  it("shows Open in Browser for a remote image", async () => {
    await open_menu("![cat](https://example.com/a.png)\n");
    await choose("Open in Browser");

    expect(on_action).toHaveBeenCalledWith(
      "image.open_in_browser",
      "https://example.com/a.png",
    );
    expect(menu_items()).toHaveLength(0);
  });

  it("Copy Image URL sends the image source", async () => {
    await open_menu(NOTE);
    await choose("Copy Image URL");

    expect(on_action).toHaveBeenCalledWith("image.copy_url", "a.png");
    expect(menu_items()).toHaveLength(0);
  });

  it("Delete Image removes the image, and one undo gives it back", async () => {
    const session = await open_menu(NOTE);
    await choose("Delete Image");

    expect(image_positions(session)).toHaveLength(0);
    session.press("z", { ctrlKey: true });
    expect(session.markdown()).toBe(NOTE);
  });

  it.each([
    ["an image in a line", NOTE, 401, "one ![cat|201](a.png) two\n"],
    ["an image on its own line", "![cat](a.png)\n", 400, "![cat|200](a.png)\n"],
    [
      "an image with a width",
      "![cat|300](a.png)\n",
      300,
      "![cat|150](a.png)\n",
    ],
  ])(
    "Resize writes the width in pixels for %s",
    async (_name, note, shown_width, expected) => {
      vi.spyOn(
        HTMLImageElement.prototype,
        "offsetWidth",
        "get",
      ).mockReturnValue(shown_width);
      const session = await open_menu(note);
      await open_resize_menu();
      await choose("50%");

      expect(session.markdown()).toBe(expected);
      expect(serialize_markdown(parse_markdown(session.markdown()))).toBe(
        expected,
      );
    },
  );

  it("Resize changes nothing while the image has no size on the screen", async () => {
    const session = await open_menu("![cat|300](a.png)\n");
    await open_resize_menu();
    await choose("50%");

    expect(session.markdown()).toBe("![cat|300](a.png)\n");
  });

  it("Original Size removes the width of the image", async () => {
    const session = await open_menu("![cat|200](a.png)\n");
    await open_resize_menu();
    await choose("Original Size");

    expect(session.markdown()).toBe("![cat](a.png)\n");
  });

  it("acts on the image under the pointer when two images touch", async () => {
    const session = await open_menu("![a](a.png)![b](b.png)\n", 0, true);
    await choose("Delete Image");

    expect(session.markdown()).toBe("![b](b.png)\n");
  });

  it("opens on the right half of an image", async () => {
    await open_menu(NOTE, 0, true);

    expect(item_labels()).toContain("Edit Alt Text");
  });

  it("closes when the image is deleted while the menu is open", async () => {
    const session = await open_menu(NOTE);
    expect(item_labels()).toContain("Delete Image");
    const pos = image_positions(session)[0] ?? -1;
    session.view.dispatch(session.view.state.tr.delete(pos, pos + 1));
    await settle();

    expect(menu_items()).toHaveLength(0);
  });
});

describe("Edit Alt Text", () => {
  it("opens an editor with the current text, in the document and with focus", async () => {
    await open_menu(NOTE);
    await choose("Edit Alt Text");

    expect(alt_input().value).toBe("cat");
    expect(document.activeElement).toBe(alt_input());
    expect(menu_items()).toHaveLength(0);
  });

  it.each([
    ["plain text", "a black cat", "one ![a black cat](a.png) two\n"],
    ["no text", "", "one ![](a.png) two\n"],
    ["brackets", "a [cat]", null],
  ])("Enter saves %s in stable Markdown", async (_name, alt, expected) => {
    const session = await open_menu(NOTE);
    await choose("Edit Alt Text");
    fill_alt(alt);
    await press_in_alt("Enter");

    const saved = session.markdown();
    if (expected !== null) expect(saved).toBe(expected);
    const reloaded = parse_markdown(saved);
    expect(reloaded.child(0).child(1).attrs["alt"]).toBe(alt);
    expect(serialize_markdown(reloaded)).toBe(saved);
    expect(has_alt_editor()).toBe(false);
  });

  it("keeps the width of the image", async () => {
    const session = await open_menu("![cat|200](a.png)\n");
    await choose("Edit Alt Text");
    fill_alt("dog");
    await press_in_alt("Enter");

    expect(session.markdown()).toBe("![dog|200](a.png)\n");
  });

  it("Escape closes the editor and keeps the old text", async () => {
    const session = await open_menu(NOTE);
    await choose("Edit Alt Text");
    fill_alt("dog");
    await press_in_alt("Escape");

    expect(has_alt_editor()).toBe(false);
    expect(session.markdown()).toBe(NOTE);
  });

  it("the close button keeps the old text", async () => {
    const session = await open_menu(NOTE);
    await choose("Edit Alt Text");
    fill_alt("dog");
    const button = document.body.querySelector<HTMLElement>(
      '[data-testid="image-alt-close"]',
    );
    button?.click();
    await settle();

    expect(has_alt_editor()).toBe(false);
    expect(session.markdown()).toBe(NOTE);
  });

  it("stays open when the focus moves to the close button", async () => {
    const session = await open_menu(NOTE);
    await choose("Edit Alt Text");
    fill_alt("dog");
    document.body
      .querySelector<HTMLElement>('[data-testid="image-alt-close"]')
      ?.focus();
    await settle();

    expect(has_alt_editor()).toBe(true);
    expect(session.markdown()).toBe(NOTE);
  });

  it("a click outside saves the text", async () => {
    const session = await open_menu(NOTE);
    await choose("Edit Alt Text");
    fill_alt("dog");
    alt_input().blur();
    await settle();

    expect(has_alt_editor()).toBe(false);
    expect(session.markdown()).toBe("one ![dog](a.png) two\n");
  });

  it("a mouse press in the note text saves the text", async () => {
    const session = await open_menu(NOTE);
    await choose("Edit Alt Text");
    fill_alt("dog");
    press_mouse_on(session.view.dom);
    await settle();

    expect(has_alt_editor()).toBe(false);
    expect(session.markdown()).toBe("one ![dog](a.png) two\n");
  });

  it("a right-click on a second image saves the text and opens the menu of that image", async () => {
    const session = await open_menu("![a](a.png) x ![b](b.png)\n");
    await choose("Edit Alt Text");
    fill_alt("dog");
    const second = image_positions(session)[1] ?? -1;
    session.view.posAtCoords = () => ({ pos: second, inside: second });
    const img = session.view.dom.querySelector('img[src$="b.png"]');
    if (!img) throw new Error("the second image is not rendered");
    press_mouse_on(img, 2);
    img.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
    );
    await settle();
    await choose("Copy Image URL");

    expect(session.markdown()).toBe("![dog](a.png) x ![b](b.png)\n");
    expect(on_action).toHaveBeenCalledWith("image.copy_url", "b.png");
  });

  it("a mouse press in the alt text editor keeps it open", async () => {
    const session = await open_menu(NOTE);
    await choose("Edit Alt Text");
    fill_alt("dog");
    press_mouse_on(alt_input());
    await settle();

    expect(has_alt_editor()).toBe(true);
    expect(session.markdown()).toBe(NOTE);
  });

  it("changes the same image after text is added before it", async () => {
    const session = await open_menu(NOTE);
    await choose("Edit Alt Text");
    session.view.dispatch(session.view.state.tr.insertText("zero ", 1));
    fill_alt("dog");
    await press_in_alt("Enter");

    expect(session.markdown()).toBe("zero one ![dog](a.png) two\n");
  });

  it("opens again for the next right-click", async () => {
    const session = await open_menu(NOTE);
    await choose("Edit Alt Text");
    await press_in_alt("Escape");
    session.view.dom
      .querySelector("img")
      ?.dispatchEvent(
        new MouseEvent("contextmenu", { bubbles: true, cancelable: true }),
      );
    await settle();
    await choose("Edit Alt Text");

    expect(alt_input().value).toBe("cat");
  });
});
