import type { EditorView } from "prosemirror-view";
import { find_scroll_container } from "$lib/features/editor/domain/scroll_container";

const CARET_MARGIN_PX = 5;

// ProseMirror skips scrollIntoView while the DOM selection is outside the
// editor, as in a new session or with the focus in another control.
export function scroll_caret_into_view(view: EditorView) {
  view.dispatch(view.state.tr.scrollIntoView());

  const scroller = find_scroll_container(view.dom.parentElement);
  if (!scroller) return;
  const caret = view.coordsAtPos(view.state.selection.head, 1);
  const is_hidden = caret.top === 0 && caret.bottom === 0;
  if (is_hidden) return;

  const frame = scroller.getBoundingClientRect();
  const above = caret.top - CARET_MARGIN_PX - frame.top;
  const below = caret.bottom + CARET_MARGIN_PX - frame.bottom;
  if (above < 0) scroller.scrollTop += above;
  else if (below > 0) scroller.scrollTop += below;
}
