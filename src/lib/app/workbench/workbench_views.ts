import type { Component } from "svelte";
import type { IconProps } from "@lucide/svelte";
import { Link, List, Tags, Compass } from "@lucide/svelte";
import {
  combined_sidebar_view_registry,
  type DynamicSidebarView,
} from "$lib/app/sidebar_views";
import { BOTTOM_PANEL_TAB_META } from "$lib/app/orchestration/bottom_panel_tabs";
import {
  BOTTOM_PANEL_TABS,
  default_view_location,
  type ContextRailTab,
  type WorkbenchLocation,
} from "$lib/app/workbench/workbench_location";

export type WorkbenchViewDef = {
  id: string;
  label: string;
  icon: Component<IconProps>;
  default_location: WorkbenchLocation;
};

const CONTEXT_RAIL_TAB_META: Record<
  ContextRailTab,
  { label: string; icon: Component<IconProps> }
> = {
  links: { label: "Links", icon: Link },
  outline: { label: "Outline", icon: List },
  metadata: { label: "Meta", icon: Tags },
  related: { label: "Related", icon: Compass },
};

function view_def(
  id: string,
  meta: { label: string; icon: Component<IconProps> },
): WorkbenchViewDef {
  return {
    id,
    label: meta.label,
    icon: meta.icon,
    default_location: default_view_location(id),
  };
}

export function workbench_views(
  dynamic_sidebar_views: DynamicSidebarView[] = [],
): WorkbenchViewDef[] {
  return [
    ...combined_sidebar_view_registry(dynamic_sidebar_views).map((meta) =>
      view_def(meta.id, meta),
    ),
    ...Object.entries(CONTEXT_RAIL_TAB_META).map(([id, meta]) =>
      view_def(id, meta),
    ),
    ...BOTTOM_PANEL_TABS.map((id) => view_def(id, BOTTOM_PANEL_TAB_META[id])),
  ];
}
