const MIN_DRAG_DISTANCE_PX = 4;

type Point = { x: number; y: number };

// The press that opens the menu can end on an item, because the menu opens under
// the pointer. That release selects nothing. A drag to an item, or a new press in
// the menu, does select.
export function create_opening_release_guard() {
  let entered_at: Point | null = null;
  let has_press = false;

  function has_moved(event: PointerEvent): boolean {
    if (!entered_at) return false;
    const dx = event.clientX - entered_at.x;
    const dy = event.clientY - entered_at.y;
    return Math.hypot(dx, dy) >= MIN_DRAG_DISTANCE_PX;
  }

  return {
    reset() {
      entered_at = null;
      has_press = false;
    },
    handle_move(event: PointerEvent) {
      entered_at ??= { x: event.clientX, y: event.clientY };
    },
    handle_press() {
      has_press = true;
    },
    handle_release(event: PointerEvent) {
      if (!has_press && !has_moved(event)) event.preventDefault();
    },
  };
}
