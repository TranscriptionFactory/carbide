import { normalize_event_to_key } from "$lib/features/hotkey";

export const OMNIBAR_FILTERS_KEY = "Alt+F";
export const OMNIBAR_MODE_KEY = "Alt+A";

export function is_omnibar_key(event: KeyboardEvent, key: string): boolean {
  return !event.isComposing && normalize_event_to_key(event) === key;
}
