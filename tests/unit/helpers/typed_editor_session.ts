import { vi } from "vitest";
import { TextSelection } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { EditorEventHandlers } from "$lib/features/editor/ports";
import { create_prosemirror_editor_port } from "$lib/features/editor/adapters/prosemirror_adapter";

function stub_layout(): void {
  Range.prototype.getClientRects = () =>
    [new DOMRect(0, 0, 1, 1)] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect(0, 0, 1, 1);
}

function text_position(view: EditorView, text: string): number {
  let found = -1;
  view.state.doc.descendants((node, pos) => {
    const index = node.isText ? (node.text ?? "").indexOf(text) : -1;
    if (found < 0 && index >= 0) found = pos + index;
  });
  if (found < 0) throw new Error(`note.md: no text "${text}" in the document`);
  return found;
}

function type_char(view: EditorView, char: string): void {
  const { from, to } = view.state.selection;
  const insert = () => view.state.tr.insertText(char, from, to);
  const handled = view.someProp("handleTextInput", (handler) =>
    handler(view, from, to, char, insert),
  );
  if (!handled) view.dispatch(insert());
}

export async function start_typed_session(
  markdown: string,
  events: Partial<EditorEventHandlers> = {},
  port_args?: Parameters<typeof create_prosemirror_editor_port>[0],
  syntax_reveal_enabled = true,
) {
  stub_layout();
  const root = document.createElement("div");
  document.body.appendChild(root);
  const session = await create_prosemirror_editor_port(port_args).start_session(
    {
      root,
      initial_markdown: markdown,
      note_path: "note.md",
      vault_id: null,
      syntax_reveal_enabled,
      events: {
        on_markdown_change: vi.fn(),
        on_dirty_state_change: vi.fn(),
        on_cursor_change: vi.fn(),
        on_selection_change: vi.fn(),
        ...events,
      },
    },
  );
  const view = session.get_view?.();
  if (!view) throw new Error("note.md: the session has no editor view");

  const select = (from: number, to = from) => {
    view.dispatch(
      view.state.tr.setSelection(
        TextSelection.create(view.state.doc, from, to),
      ),
    );
  };

  return {
    view,
    session,
    markdown: () => session.get_markdown(),
    cursor_at_start: () => {
      select(1);
    },
    cursor_before: (text: string) => {
      select(text_position(view, text));
    },
    cursor_after: (text: string) => {
      select(text_position(view, text) + text.length);
    },
    select_text: (text: string) => {
      const from = text_position(view, text);
      select(from, from + text.length);
    },
    type: (text: string) => {
      for (const char of text) type_char(view, char);
    },
    press: (key: string, modifiers: KeyboardEventInit = {}) =>
      view.someProp("handleKeyDown", (handler) =>
        handler(
          view,
          new KeyboardEvent("keydown", {
            key,
            bubbles: true,
            cancelable: true,
            ...modifiers,
          }),
        ),
      ) === true,
    destroy: () => {
      session.destroy();
      root.remove();
    },
  };
}

export type TypedEditorSession = Awaited<
  ReturnType<typeof start_typed_session>
>;
