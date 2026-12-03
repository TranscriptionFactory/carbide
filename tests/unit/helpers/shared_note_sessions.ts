import { vi, type Mock } from "vitest";
import type { EditorView } from "prosemirror-view";
import type {
  EditorPort,
  EditorSession,
  SourceSurfaceSync,
} from "$lib/features/editor/ports";

export type PaneSession = {
  session: EditorSession;
  view: EditorView;
  on_markdown_change: Mock<(markdown: string) => void>;
  on_dirty_state_change: Mock<(is_dirty: boolean) => void>;
};

export async function start_pane(
  port: EditorPort,
  initial_markdown: string,
  note_path = "shared.md",
  source_surface?: SourceSurfaceSync,
): Promise<PaneSession> {
  const root = document.createElement("div");
  document.body.appendChild(root);
  const on_markdown_change = vi.fn<(markdown: string) => void>();
  const on_dirty_state_change = vi.fn<(is_dirty: boolean) => void>();
  const session = await port.start_session({
    root,
    initial_markdown,
    note_path,
    vault_id: null,
    syntax_reveal_enabled: true,
    events: { on_markdown_change, on_dirty_state_change },
    ...(source_surface && { source_surface }),
  });
  const view = session.get_view?.();
  if (!view) throw new Error(`${note_path}: session exposes no view`);
  return { session, view, on_markdown_change, on_dirty_state_change };
}

export function text_end(view: EditorView): number {
  return view.state.doc.content.size - 1;
}

export function type_at(view: EditorView, pos: number, text: string) {
  view.dispatch(view.state.tr.insertText(text, pos));
}

export function last_dirty(pane: PaneSession): boolean | undefined {
  return pane.on_dirty_state_change.mock.calls.at(-1)?.[0];
}

export function switch_note(
  session: EditorSession,
  note_path: string,
  markdown: string,
) {
  session.open_buffer({
    note_path,
    vault_id: null,
    initial_markdown: markdown,
    restore_policy: "reuse_cache",
  });
}

export function pos_of(view: EditorView, text: string): number {
  let found: number | null = null;
  view.state.doc.descendants((node, pos) => {
    if (found !== null || !node.isText) return found === null;
    const index = node.text?.indexOf(text) ?? -1;
    if (index >= 0) found = pos + index;
    return false;
  });
  if (found === null) throw new Error(`"${text}" is not in the document`);
  return found;
}
