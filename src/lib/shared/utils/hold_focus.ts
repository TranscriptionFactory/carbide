export function is_in_editor(element: Element | null): boolean {
  return Boolean(element?.closest(".ProseMirror, .cm-editor"));
}

// The editor takes the focus when it shows a note. Text that the user types in
// another field at that time would then go into the note. This gives the focus
// back at once, until the returned function runs or the user moves it. Each
// other field can take the focus, and is then the one that gets it back.
export function hold_focus(): () => void {
  let held =
    document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;

  const give_back = ({ target }: FocusEvent) => {
    if (!(target instanceof HTMLElement) || target === held) return;
    if (!is_in_editor(target)) {
      held = target;
      return;
    }
    if (held?.isConnected && held !== document.body) held.focus();
    else target.blur();
  };
  const release = () => {
    document.removeEventListener("focusin", give_back, true);
    document.removeEventListener("pointerdown", release, true);
    document.removeEventListener("keydown", release_on_tab, true);
  };
  const release_on_tab = (event: KeyboardEvent) => {
    if (event.key === "Tab") release();
  };

  document.addEventListener("focusin", give_back, true);
  document.addEventListener("pointerdown", release, true);
  document.addEventListener("keydown", release_on_tab, true);
  return release;
}
