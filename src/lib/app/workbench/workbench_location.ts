import type { SidebarView } from "$lib/app/sidebar_views";
import {
  is_workbench_location,
  type ViewLocations,
  type WorkbenchLocation,
} from "$lib/shared/types/editor_settings";

export {
  WORKBENCH_LOCATIONS,
  is_workbench_location,
  coerce_view_locations,
  type ViewLocations,
  type WorkbenchLocation,
} from "$lib/shared/types/editor_settings";

export const SECONDARY_DEFAULT_VIEWS = [
  "assistant",
  "links",
  "outline",
  "metadata",
  "related",
] as const;

export const PANEL_DEFAULT_VIEWS = [
  "terminal",
  "problems",
  "lsp_results",
  "query",
  "trust",
] as const;

export type WorkbenchViewId = SidebarView;

export const WORKBENCH_LOCATION_LABELS: Record<WorkbenchLocation, string> = {
  primary: "Primary Side Bar",
  secondary: "Secondary Side Bar",
  panel: "Panel",
};

export function default_view_location(id: WorkbenchViewId): WorkbenchLocation {
  if ((SECONDARY_DEFAULT_VIEWS as readonly string[]).includes(id))
    return "secondary";
  if ((PANEL_DEFAULT_VIEWS as readonly string[]).includes(id)) return "panel";
  return "primary";
}

export function resolve_view_location(
  id: WorkbenchViewId,
  overrides: ViewLocations | undefined,
): WorkbenchLocation {
  const stored = overrides?.[id];
  return is_workbench_location(stored) ? stored : default_view_location(id);
}

export function with_view_location(
  overrides: ViewLocations,
  id: WorkbenchViewId,
  location: WorkbenchLocation,
): ViewLocations {
  const { [id]: _previous, ...rest } = overrides;
  return location === default_view_location(id)
    ? rest
    : { ...rest, [id]: location };
}
