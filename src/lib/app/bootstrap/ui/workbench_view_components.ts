import type { Component } from "svelte";
import { SIDEBAR_VIEWS } from "$lib/app/sidebar_views";
import { GraphPanel } from "$lib/features/graph";
import { TaskPanel } from "$lib/features/task";
import { TagPanel } from "$lib/features/tags";
import { SourceControlPanel } from "$lib/features/git";
import { DailyNotesPanel } from "$lib/features/daily_notes";
import { LinksPanel, RelatedPanel } from "$lib/features/links";
import { OutlinePanel } from "$lib/features/outline";
import { MetadataPanel } from "$lib/features/metadata";
import SidebarExplorerView from "$lib/app/bootstrap/ui/sidebar_explorer_view.svelte";
import SidebarStarredView from "$lib/app/bootstrap/ui/sidebar_starred_view.svelte";
import SidebarDashboardView from "$lib/app/bootstrap/ui/sidebar_dashboard_view.svelte";

type LazyModule = Promise<{ default: Component }>;

export type ViewBody =
  | { kind: "eager"; component: Component }
  | { kind: "lazy"; load: () => LazyModule; error: string };

function eager(component: Component): ViewBody {
  return { kind: "eager", component };
}

function lazy(
  load: () => LazyModule,
  error = "Failed to load panel",
): ViewBody {
  return { kind: "lazy", load, error };
}

/* Getters, not values: the feature barrels above sit in an import cycle with
   the $lib/app barrel (feature panel → $lib/app → AppShell → … → this file).
   Eager map values dereference the bindings during module evaluation and
   throw a TDZ ReferenceError; getters defer the access to render time.
   Plugin views are not listed: their component comes from the plugin store. */
export const WORKBENCH_VIEW_BODIES: Record<string, ViewBody> = {
  get [SIDEBAR_VIEWS.explorer]() {
    return eager(SidebarExplorerView);
  },
  get [SIDEBAR_VIEWS.starred]() {
    return eager(SidebarStarredView);
  },
  get [SIDEBAR_VIEWS.dashboard]() {
    return eager(SidebarDashboardView);
  },
  get [SIDEBAR_VIEWS.graph]() {
    return eager(GraphPanel);
  },
  get [SIDEBAR_VIEWS.tasks]() {
    return eager(TaskPanel);
  },
  get [SIDEBAR_VIEWS.tags]() {
    return eager(TagPanel);
  },
  get [SIDEBAR_VIEWS.source_control]() {
    return eager(SourceControlPanel);
  },
  get [SIDEBAR_VIEWS.daily_notes]() {
    return eager(DailyNotesPanel);
  },
  get links() {
    return eager(LinksPanel);
  },
  get outline() {
    return eager(OutlinePanel);
  },
  get metadata() {
    return eager(MetadataPanel);
  },
  get related() {
    return eager(RelatedPanel);
  },
  assistant: lazy(
    () => import("$lib/features/assistant/ui/assistant_panel_tab.svelte"),
    "Failed to load the assistant panel",
  ),
  terminal: lazy(
    () => import("$lib/features/terminal/ui/terminal_panel_content.svelte"),
    "Failed to load terminal",
  ),
  problems: lazy(
    () => import("$lib/features/lint/ui/problems_panel_content.svelte"),
  ),
  lsp_results: lazy(
    () => import("$lib/features/lsp/ui/lsp_results_panel_content.svelte"),
  ),
  query: lazy(
    () => import("$lib/features/query/ui/query_panel_content.svelte"),
  ),
  trust: lazy(
    () => import("$lib/features/document/ui/trust_panel_content.svelte"),
    "Failed to load trust panel",
  ),
};

/* Views whose primary side bar header shows the vault switcher; every other
   view shows its label. */
export const VAULT_HEADER_VIEWS: ReadonlySet<string> = new Set([
  SIDEBAR_VIEWS.explorer,
  SIDEBAR_VIEWS.graph,
  SIDEBAR_VIEWS.tasks,
  SIDEBAR_VIEWS.tags,
]);
