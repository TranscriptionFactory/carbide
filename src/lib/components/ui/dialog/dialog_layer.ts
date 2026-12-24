import { createContext } from "svelte";

export const [get_dialog_open, set_dialog_open] =
  createContext<() => boolean>();

export function focus_dialog_below(closing: HTMLElement | null): void {
  const top = [
    ...document.querySelectorAll<HTMLElement>(
      '[aria-modal="true"][data-state="open"]',
    ),
  ]
    .filter((dialog) => dialog !== closing)
    .at(-1);
  if (top && !top.contains(document.activeElement)) {
    top.focus({ preventScroll: true });
  }
}
