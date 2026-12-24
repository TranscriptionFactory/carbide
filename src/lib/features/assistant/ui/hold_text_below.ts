function anchors_scroll_itself(): boolean {
  return typeof CSS !== "undefined" && CSS.supports("overflow-anchor", "auto");
}

// WebKit does not keep the scroll position when content above it changes its
// height. Call this before a section folds or unfolds, and the returned function
// after it: the text that follows the section then stays where it was.
export function hold_text_below(
  section: HTMLElement,
  scroller: HTMLElement,
): () => void {
  const view = scroller.getBoundingClientRect();
  const before = section.getBoundingClientRect();
  if (before.top >= view.top || anchors_scroll_itself()) return () => {};

  return () => {
    const after = section.getBoundingClientRect();
    if (after.height === before.height) return;
    const is_read_inside = before.bottom > view.bottom;
    scroller.scrollTop += is_read_inside
      ? after.top - view.top
      : after.bottom - before.bottom;
  };
}
