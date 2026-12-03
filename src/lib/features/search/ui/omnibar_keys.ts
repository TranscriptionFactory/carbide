export type OmnibarKey = { code: string; letter: string };

export const OMNIBAR_FILTERS_KEY: OmnibarKey = { code: "KeyF", letter: "F" };
export const OMNIBAR_MODE_KEY: OmnibarKey = { code: "KeyA", letter: "A" };

export function is_omnibar_key(
  event: KeyboardEvent,
  key: OmnibarKey,
): boolean {
  return (
    event.code === key.code &&
    event.altKey &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.shiftKey &&
    !event.isComposing
  );
}

export function omnibar_key_label(key: OmnibarKey, mac: boolean): string {
  return mac ? `⌥${key.letter}` : `Alt+${key.letter}`;
}
