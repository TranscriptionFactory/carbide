import type { Tab } from "$lib/features/tab/types/tab";

export function tab_display_title(
  tab: Tab,
  session_title: (session_id: string) => string | undefined,
): string {
  if (tab.kind !== "assistant_session") return tab.title;
  return session_title(tab.session_id) ?? tab.title;
}
