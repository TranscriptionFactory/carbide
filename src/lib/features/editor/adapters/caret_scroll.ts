import type { EditorView } from "prosemirror-view";
import { find_scroll_container } from "$lib/features/editor/domain/scroll_container";

const CARET_MARGIN_PX = 5;
const stop_scroll_of = new WeakMap<HTMLElement, () => void>();

// ProseMirror skips scrollIntoView while the DOM selection is outside the
// editor, as in a new session or with the focus in another control.
export function scroll_caret_into_view(view: EditorView) {
  view.dispatch(view.state.tr.scrollIntoView());

  const scroller = find_scroll_container(view.dom.parentElement);
  if (!scroller) return;
  stop_scroll_of.get(scroller)?.();
  const caret = view.coordsAtPos(view.state.selection.head, 1);
  const is_hidden = caret.top === 0 && caret.bottom === 0;
  if (is_hidden) return;

  const frame = scroller.getBoundingClientRect();
  const above = caret.top - CARET_MARGIN_PX - frame.top;
  const below = caret.bottom + CARET_MARGIN_PX - frame.bottom;
  if (above < 0) scroller.scrollTop += above;
  else if (below > 0) scroller.scrollTop += below;
}

const REST_FRAMES = 6;
const MAX_FRAMES = 240;
const MAX_AIMS = 5;
const USER_SCROLL_EVENTS = ["wheel", "touchmove", "pointerdown", "keydown"];

function is_block_in_view(block: Element, scroller: HTMLElement): boolean {
  const frame = scroller.getBoundingClientRect();
  const { top, bottom } = block.getBoundingClientRect();
  return (
    top >= frame.top - 1 &&
    Math.min(bottom, top + frame.height) <= frame.bottom + 1
  );
}

// A smooth scroll stops early when the height of the note changes under it.
// Each time the pane comes to rest with the block out of view, this scrolls
// again, until the user scrolls or a limit is reached.
export function scroll_block_into_view(view: EditorView, pos: number) {
  const doc = view.state.doc;
  const find_block = () => {
    if (view.isDestroyed || view.state.doc !== doc) return null;
    const node = view.nodeDOM(pos);
    return node instanceof HTMLElement ? node : (node?.parentElement ?? null);
  };
  let block = find_block();
  if (!block) return;
  block.scrollIntoView({ behavior: "smooth", block: "start" });

  const scroller = find_scroll_container(view.dom.parentElement);
  if (!scroller) return;
  stop_scroll_of.get(scroller)?.();

  const listeners = new AbortController();
  const stop = () => {
    listeners.abort();
  };
  stop_scroll_of.set(scroller, stop);
  for (const event of USER_SCROLL_EVENTS) {
    window.addEventListener(event, stop, {
      capture: true,
      passive: true,
      signal: listeners.signal,
    });
  }

  let last_top = scroller.scrollTop;
  let rest_frames = 0;
  let frames = 0;
  let aims = 0;
  const check = () => {
    if (listeners.signal.aborted) return;
    // A decoration can draw the block again as a new element.
    if (!block?.isConnected) block = find_block();
    if (!block?.getClientRects().length || ++frames > MAX_FRAMES) {
      stop();
      return;
    }
    rest_frames = scroller.scrollTop === last_top ? rest_frames + 1 : 0;
    last_top = scroller.scrollTop;
    if (rest_frames >= REST_FRAMES) {
      if (is_block_in_view(block, scroller) || aims++ >= MAX_AIMS) {
        stop();
        return;
      }
      block.scrollIntoView({ behavior: "auto", block: "start" });
      rest_frames = 0;
    }
    requestAnimationFrame(check);
  };
  requestAnimationFrame(check);
}
