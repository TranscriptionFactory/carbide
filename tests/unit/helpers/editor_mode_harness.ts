import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  open_note_workspace,
  type NoteWorkspace,
} from "./note_workspace_harness";

const SYNC_MS = 400;

export type EditorViewMode = "visual mode" | "source mode" | "split view";
export type TypedPane = "visual" | "source";

export const TYPED_PANES: [EditorViewMode, TypedPane][] = [
  ["visual mode", "visual"],
  ["source mode", "source"],
  ["split view", "visual"],
  ["split view", "source"],
];

export async function open_note_in(
  mode: EditorViewMode,
  markdown: string,
): Promise<NoteWorkspace> {
  const workspace = await open_note_workspace({ "a.md": markdown });
  await workspace.open("a.md");
  if (mode === "split view") await workspace.split();
  if (mode === "source mode") {
    await workspace.run(ACTION_IDS.editor_toggle_mode);
    await workspace.source_ready();
  }
  return workspace;
}

export function type_after(ws: NoteWorkspace, pane: TypedPane, at: string) {
  if (pane === "source") {
    const view = ws.stores.editor.source_view_getter?.();
    if (!view) throw new Error("no source pane");
    const from = view.state.doc.toString().indexOf(at) + at.length;
    view.dispatch({
      changes: { from, insert: " typed" },
      selection: { anchor: from + " typed".length },
    });
    return;
  }
  const view = ws.app.services.editor.get_editor_view();
  if (!view) throw new Error("no visual pane");
  let end = -1;
  view.state.doc.descendants((node, pos) => {
    const index = node.isText ? (node.text ?? "").indexOf(at) : -1;
    if (index >= 0) end = pos + index + at.length;
  });
  view.dispatch(view.state.tr.insertText(" typed", end));
}

export function wait_for_sync() {
  return new Promise((resolve) => setTimeout(resolve, SYNC_MS));
}

export function focus_typed_pane(ws: NoteWorkspace, pane: TypedPane) {
  const source_view = ws.stores.editor.source_view_getter?.();
  if (pane === "source") source_view?.focus();
  else source_view?.contentDOM.blur();
}

export async function saved_text(ws: NoteWorkspace): Promise<string> {
  await wait_for_sync();
  await ws.run(ACTION_IDS.note_request_save);
  return ws.read("a.md");
}
