import type { Component } from "svelte";
import type { IconProps } from "@lucide/svelte";
import {
  Bot,
  CircleAlert,
  Compass,
  Link,
  List,
  Search,
  ShieldCheck,
  Tags,
  Terminal,
  Zap,
} from "@lucide/svelte";
import {
  SIDEBAR_VIEWS,
  combined_sidebar_view_registry,
  resolve_sidebar_views_config,
  type DynamicSidebarView,
  type SidebarViewConfigEntry,
} from "$lib/app/sidebar_views";
import {
  PANEL_DEFAULT_VIEWS,
  SECONDARY_DEFAULT_VIEWS,
  default_view_location,
  type WorkbenchLocation,
  type WorkbenchViewId,
} from "$lib/app/workbench/workbench_location";

export type WorkbenchViewDef = {
  id: string;
  label: string;
  icon: Component<IconProps>;
  default_location: WorkbenchLocation;
  vault_only: boolean;
  keep_alive: boolean;
  requires_note: boolean;
  nav_region: "outline" | null;
};

type ViewMeta = { label: string; icon: Component<IconProps> };

export const WORKBENCH_VIEW_META: Record<
  | (typeof SECONDARY_DEFAULT_VIEWS)[number]
  | (typeof PANEL_DEFAULT_VIEWS)[number],
  ViewMeta
> = {
  assistant: { label: "Assistant", icon: Bot },
  links: { label: "Links", icon: Link },
  outline: { label: "Outline", icon: List },
  metadata: { label: "Meta", icon: Tags },
  related: { label: "Related", icon: Compass },
  terminal: { label: "Terminal", icon: Terminal },
  problems: { label: "Problems", icon: CircleAlert },
  lsp_results: { label: "LSP", icon: Zap },
  query: { label: "Query", icon: Search },
  trust: { label: "Trust", icon: ShieldCheck },
};

const NOTE_CONTEXT_VIEWS: ReadonlySet<string> = new Set([
  "links",
  "outline",
  "metadata",
  "related",
]);

function view_def(
  id: string,
  meta: ViewMeta,
  options: { vault_only: boolean; keep_alive: boolean },
): WorkbenchViewDef {
  return {
    id,
    label: meta.label,
    icon: meta.icon,
    default_location: default_view_location(id),
    vault_only: options.vault_only,
    keep_alive: options.keep_alive,
    requires_note: NOTE_CONTEXT_VIEWS.has(id),
    nav_region: id === "outline" ? "outline" : null,
  };
}

export function workbench_views(
  dynamic_sidebar_views: DynamicSidebarView[] = [],
): WorkbenchViewDef[] {
  const dynamic_ids = new Set(dynamic_sidebar_views.map((view) => view.id));
  return [
    ...combined_sidebar_view_registry(dynamic_sidebar_views).map((meta) =>
      view_def(meta.id, meta, {
        vault_only: meta.vault_only,
        keep_alive:
          meta.id === SIDEBAR_VIEWS.explorer || dynamic_ids.has(meta.id),
      }),
    ),
    ...[...SECONDARY_DEFAULT_VIEWS, ...PANEL_DEFAULT_VIEWS].map((id) =>
      view_def(id, WORKBENCH_VIEW_META[id], {
        vault_only: false,
        keep_alive: false,
      }),
    ),
  ];
}

export function workbench_view_def(
  id: WorkbenchViewId,
  dynamic_sidebar_views: DynamicSidebarView[] = [],
): WorkbenchViewDef | undefined {
  return workbench_views(dynamic_sidebar_views).find((view) => view.id === id);
}

export type LocationViewsInput = {
  dynamic_sidebar_views: DynamicSidebarView[];
  sidebar_views_config: SidebarViewConfigEntry[] | null | undefined;
  view_location: (id: WorkbenchViewId) => WorkbenchLocation;
  vault_mode: boolean;
};

export function location_views(
  location: WorkbenchLocation,
  input: LocationViewsInput,
): WorkbenchViewDef[] {
  const config = resolve_sidebar_views_config(
    input.sidebar_views_config,
    input.dynamic_sidebar_views,
  );
  const config_rank = new Map(config.map((entry, index) => [entry.id, index]));
  const hidden = new Set(
    config.filter((entry) => !entry.visible).map((entry) => entry.id),
  );
  const order = (view: WorkbenchViewDef, index: number) =>
    (view.default_location === location ? 0 : 1) * 1_000_000 +
    (config_rank.get(view.id) ?? config_rank.size + index);

  return workbench_views(input.dynamic_sidebar_views)
    .map((view, index) => ({ view, rank: order(view, index) }))
    .filter(
      ({ view }) =>
        input.view_location(view.id) === location &&
        (input.vault_mode || !view.vault_only) &&
        !(location === "primary" && hidden.has(view.id)),
    )
    .sort((a, b) => a.rank - b.rank)
    .map(({ view }) => view);
}

export type LocationReconcile = {
  active_view: WorkbenchViewId | null;
  close: boolean;
};

export function reconcile_location(
  active_view: WorkbenchViewId | null,
  view_ids: WorkbenchViewId[],
): LocationReconcile | null {
  if (active_view !== null && view_ids.includes(active_view)) return null;
  const next = view_ids[0] ?? null;
  if (next === active_view) return null;
  return { active_view: next, close: next === null };
}
