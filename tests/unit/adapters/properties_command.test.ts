/** @vitest-environment jsdom */
import { flushSync, tick } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AllSelection } from "prosemirror-state";
import { MetadataStore } from "$lib/features/metadata";
import {
  start_typed_session,
  type TypedEditorSession,
} from "../helpers/typed_editor_session";

let session: TypedEditorSession | null = null;

afterEach(() => {
  session?.destroy();
  session = null;
});

async function open(markdown: string, { enabled = true } = {}) {
  const on_add = vi.fn();
  session = await start_typed_session(
    markdown,
    {},
    {
      frontmatter_widget: {
        metadata_store: new MetadataStore(),
        is_enabled: () => enabled,
        on_update: vi.fn(),
        on_add,
        on_remove: vi.fn(),
        on_load_suggestions: vi.fn(),
      },
    },
  );
  await settle();
  return { editor: session, on_add };
}

async function settle() {
  await tick();
  flushSync();
}

async function run_properties(editor: TypedEditorSession, before?: string) {
  if (before) editor.cursor_before(before);
  else editor.cursor_at_start();
  editor.type("/properties");
  editor.press("Enter");
  await settle();
}

function key_field(editor: TypedEditorSession) {
  return editor.view.dom.querySelector<HTMLInputElement>(
    'input[placeholder="Key"]',
  );
}

function press_in(field: HTMLInputElement | null, key: string) {
  field?.dispatchEvent(
    new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
  );
}

async function escape_form(editor: TypedEditorSession) {
  for (let press = 0; press < 2; press++) {
    press_in(key_field(editor), "Escape");
    await settle();
  }
}

describe("/properties", () => {
  it("opens the add-property form with the key field focused", async () => {
    const { editor } = await open("hello\n");

    await run_properties(editor);

    expect(key_field(editor)).not.toBeNull();
    expect(document.activeElement).toBe(key_field(editor));
  });

  it("adds the property that the user types", async () => {
    const { editor, on_add } = await open("hello\n");
    await run_properties(editor);
    const key = key_field(editor);
    if (!key) throw new Error("the form has no key field");

    key.value = "status";
    key.dispatchEvent(new Event("input", { bubbles: true }));
    await settle();
    press_in(key, "Enter");

    expect(on_add).toHaveBeenCalledWith("status", "");
  });

  it("removes the empty block on Escape", async () => {
    const { editor } = await open("hello\n");
    await run_properties(editor);

    await escape_form(editor);

    expect(editor.markdown()).toBe("hello\n");
    expect(editor.view.hasFocus()).toBe(true);
  });

  it("puts the block at the top of the note", async () => {
    const { editor } = await open("hello\n\nworld\n");

    await run_properties(editor, "world");

    expect(editor.markdown()).toBe("---\n---\n\nhello\n\nworld\n");
    expect(editor.view.state.selection.$from.parent.textContent).toBe("world");
  });

  it("leaves a table cell in place", async () => {
    const table = "| aa | bb |\n| --- | --- |\n| cc | dd |\n";
    const { editor } = await open(table);

    await run_properties(editor, "cc");

    expect(editor.markdown()).toBe(`---\n---\n\n${table}`);
  });

  it("can be undone, with the edits before it", async () => {
    const { editor } = await open("hello\n");
    editor.cursor_after("hello");
    editor.press("Enter");
    editor.type("more");
    editor.press("Enter");
    editor.type("/properties");
    editor.press("Enter");
    await settle();

    for (let step = 0; step < 30; step++) editor.press("z", { ctrlKey: true });

    expect(editor.markdown()).toBe("hello\n");
  });

  it("is not in the menu when the inline properties are off", async () => {
    const { editor } = await open("hello\n", { enabled: false });

    await run_properties(editor);

    expect(editor.view.state.doc.firstChild?.type.name).toBe("paragraph");
  });

  it("does not make a second block", async () => {
    const { editor } = await open("---\ntitle: a\n---\n\nhello\n");

    await run_properties(editor, "hello");

    let blocks = 0;
    editor.view.state.doc.descendants((node) => {
      if (node.type.name === "frontmatter") blocks++;
    });
    expect(blocks).toBe(1);
  });
});

describe("an empty block that was in the note", () => {
  const NOTE = "---\n---\n\nhello\n";

  it("shows its header, with no open form and no change of the text", async () => {
    const { editor } = await open(NOTE);

    expect(editor.view.dom.textContent).toContain("Properties (0)");
    expect(key_field(editor)).toBeNull();
    expect(editor.markdown()).toBe(NOTE);
  });

  it("stays after + and Escape", async () => {
    const { editor } = await open(NOTE);
    editor.view.dom
      .querySelector<HTMLButtonElement>('button[title="Add property"]')
      ?.click();
    await settle();
    expect(key_field(editor)).not.toBeNull();

    await escape_form(editor);

    expect(key_field(editor)).toBeNull();
    expect(editor.markdown()).toBe(NOTE);
  });
});

describe("the frontmatter guard", () => {
  const NOTE = "---\ntitle: a\n---\n\nhello\n";

  it("keeps the frontmatter when the user deletes everything", async () => {
    const { editor } = await open(NOTE);
    const { state } = editor.view;

    editor.view.dispatch(
      state.tr.setSelection(new AllSelection(state.doc)).deleteSelection(),
    );

    expect(editor.markdown()).toContain("title: a");
  });

  it("keeps the frontmatter when a paste replaces everything", async () => {
    const { editor } = await open(NOTE);
    const { state } = editor.view;

    editor.view.dispatch(
      state.tr
        .setSelection(new AllSelection(state.doc))
        .replaceSelectionWith(
          state.schema.node("paragraph", null, state.schema.text("pasted")),
        )
        .setMeta("paste", true),
    );

    expect(editor.markdown()).toContain("title: a");
  });
});
