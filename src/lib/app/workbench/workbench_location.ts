import type { SidebarView } from "$lib/app/sidebar_views";

export type WorkbenchLocation = "primary" | "secondary" | "panel";

export const CONTEXT_RAIL_TABS = [
  "links",
  "outline",
  "metadata",
  "related",
] as const;
export type ContextRailTab = (typeof CONTEXT_RAIL_TABS)[number];

export const BOTTOM_PANEL_TABS = [
  "terminal",
  "problems",
  "lsp_results",
  "query",
  "assistant",
  "trust",
] as const;
export type BottomPanelTab = (typeof BOTTOM_PANEL_TABS)[number];

export type WorkbenchViewId = SidebarView | ContextRailTab | BottomPanelTab;

export function is_context_rail_tab(id: string): id is ContextRailTab {
  return (CONTEXT_RAIL_TABS as readonly string[]).includes(id);
}

export function is_bottom_panel_tab(id: string): id is BottomPanelTab {
  return (BOTTOM_PANEL_TABS as readonly string[]).includes(id);
}

export function default_view_location(id: WorkbenchViewId): WorkbenchLocation {
  if (is_context_rail_tab(id)) return "secondary";
  if (is_bottom_panel_tab(id)) return "panel";
  return "primary";
}
