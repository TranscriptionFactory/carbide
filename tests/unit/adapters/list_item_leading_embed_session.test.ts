/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { Node as PmNode } from "prosemirror-model";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";
import {
  parse_markdown,
  serialize_markdown,
} from "$lib/features/editor/adapters/markdown_pipeline";
import type { EditorSession } from "$lib/features/editor/ports";

type ItemShape = { types: string[]; texts: string[] };

async function start_session(initial_markdown: string): Promise<{
  session: EditorSession;
  view: EditorView;
  root: HTMLElement;
}> {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const session = await create_prosemirror_editor_port().start_session({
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
    },
  });
  const view = session.get_view?.();
  if (!view) throw new Error("session exposes no editor view");
  return { session, view, root };
}

function text_position(doc: PmNode, text: string, offset: number): number {
  const hits: number[] = [];
  doc.descendants((node, pos) => {
    if (node.isText && node.text === text) hits.push(pos + offset);
    return hits.length === 0;
  });
  const [hit] = hits;
  if (hit === undefined) throw new Error(`no text node "${text}" in the doc`);
  return hit;
}

function first_item_paragraph_start(doc: PmNode): number {
  const hits: number[] = [];
  doc.descendants((node, pos) => {
    if (hits.length > 0) return false;
    if (node.type.name !== "list_item") return true;
    if (node.firstChild?.type.name === "paragraph") hits.push(pos + 2);
    return false;
  });
  const [hit] = hits;
  if (hit === undefined)
    throw new Error("the first list item does not start with a paragraph");
  return hit;
}

function place_caret(view: EditorView, pos: number): void {
  view.dispatch(
    view.state.tr.setSelection(TextSelection.create(view.state.doc, pos)),
  );
}

function press_enter(view: EditorView): string[] {
  const errors: string[] = [];
  const record = (event: ErrorEvent) => {
    errors.push(String(event.error ?? event.message));
    event.preventDefault();
  };
  window.addEventListener("error", record);
  view.dom.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      keyCode: 13,
      bubbles: true,
      cancelable: true,
    }),
  );
  window.removeEventListener("error", record);
  return errors;
}

function list_item_shapes(doc: PmNode): ItemShape[] {
  const items: ItemShape[] = [];
  doc.descendants((node) => {
    if (node.type.name !== "list_item") return true;
    const types: string[] = [];
    const texts: string[] = [];
    node.forEach((child) => {
      types.push(child.type.name);
      texts.push(child.textContent);
    });
    items.push({ types, texts });
    return false;
  });
  return items;
}

function expect_saved_form_stable(saved: string, item_types: string[][]): void {
  let current = saved;
  for (let i = 0; i < 3; i++) {
    const doc = parse_markdown(current);
    expect(list_item_shapes(doc).map((item) => item.types)).toEqual(item_types);
    current = serialize_markdown(doc);
    expect(current).toBe(saved);
  }
}

describe("splitting a list item led by an embed in an editor session", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
  });

  async function open(
    markdown: string,
  ): Promise<{ session: EditorSession; view: EditorView }> {
    const { session, view, root } = await start_session(markdown);
    cleanup = () => {
      session.destroy();
      root.remove();
    };
    return { session, view };
  }

  it("splits at a caret inside the paragraph after the embed", async () => {
    const { session, view } = await open("- ![[note]]\n\n  after\n");
    place_caret(view, text_position(view.state.doc, "after", 2));

    expect(press_enter(view)).toEqual([]);

    expect(list_item_shapes(view.state.doc)).toEqual([
      {
        types: ["paragraph", "note_embed", "paragraph"],
        texts: ["", "", "af"],
      },
      { types: ["paragraph"], texts: ["ter"] },
    ]);
    expect(() => {
      view.state.doc.check();
    }).not.toThrow();

    const saved = session.get_markdown();
    expect(saved).toBe("- ![[note]]\n\n  af\n- ter\n");
    expect_saved_form_stable(saved, [
      ["paragraph", "note_embed", "paragraph"],
      ["paragraph"],
    ]);
  });

  it("splits at the empty first line of an item made of an embed", async () => {
    const { session, view } = await open("- ![[note]]\n");
    place_caret(view, first_item_paragraph_start(view.state.doc));

    expect(press_enter(view)).toEqual([]);

    expect(list_item_shapes(view.state.doc)).toEqual([
      { types: ["paragraph"], texts: [""] },
      { types: ["paragraph", "note_embed"], texts: ["", ""] },
    ]);
    expect(() => {
      view.state.doc.check();
    }).not.toThrow();

    const saved = session.get_markdown();
    expect(saved).toBe("-\n- ![[note]]\n");
    expect_saved_form_stable(saved, [
      ["paragraph"],
      ["paragraph", "note_embed"],
    ]);
  });
});
