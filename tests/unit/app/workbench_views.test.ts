import { describe, expect, it } from "vitest";
import { Puzzle } from "@lucide/svelte";
import {
  location_views,
  reconcile_location,
  workbench_views,
  type LocationViewsInput,
} from "$lib/app/workbench/workbench_views";
import { SIDEBAR_VIEW_REGISTRY } from "$lib/app/sidebar_views";
import {
  resolve_view_location,
  type ViewLocations,
  type WorkbenchLocation,
} from "$lib/app/workbench/workbench_location";

const PLUGIN = { id: "acme:panel", label: "Acme", icon: Puzzle };

function ids_at(location: string, views = workbench_views()) {
  return views.filter((v) => v.default_location === location).map((v) => v.id);
}

function input(
  overrides: ViewLocations = {},
  extra: Partial<LocationViewsInput> = {},
): LocationViewsInput {
  return {
    dynamic_sidebar_views: [],
    sidebar_views_config: null,
    view_location: (id) => resolve_view_location(id, overrides),
    vault_mode: true,
    ...extra,
  };
}

function ids_in(location: WorkbenchLocation, view_input: LocationViewsInput) {
  return location_views(location, view_input).map((v) => v.id);
}

describe("workbench_views", () => {
  it("assigns the default location of every built-in view", () => {
    expect(ids_at("primary")).toEqual(SIDEBAR_VIEW_REGISTRY.map((v) => v.id));
    expect(ids_at("secondary")).toEqual([
      "assistant",
      "links",
      "outline",
      "metadata",
      "related",
    ]);
    expect(ids_at("panel")).toEqual([
      "terminal",
      "problems",
      "lsp_results",
      "query",
      "trust",
    ]);
  });

  it("has no separate rag chat view", () => {
    expect(workbench_views().map((v) => v.id)).not.toContain("rag");
  });

  it("gives every view a unique id, a label and an icon", () => {
    const views = workbench_views();

    expect(new Set(views.map((v) => v.id)).size).toBe(views.length);
    for (const view of views) {
      expect(view.label, view.id).not.toBe("");
      expect(view.icon, view.id).toBeDefined();
    }
  });

  it("adds plugin views as vault-only, kept-alive primary views", () => {
    expect(workbench_views([PLUGIN]).find((v) => v.id === PLUGIN.id)).toEqual({
      id: PLUGIN.id,
      label: "Acme",
      icon: Puzzle,
      default_location: "primary",
      vault_only: true,
      keep_alive: true,
      requires_note: false,
      nav_region: null,
    });
  });

  it("attaches per-view behaviour to the view, not the host", () => {
    const by_id = new Map(workbench_views().map((v) => [v.id, v]));
    expect(by_id.get("explorer")?.keep_alive).toBe(true);
    expect(by_id.get("terminal")?.keep_alive).toBe(false);
    expect(by_id.get("outline")?.nav_region).toBe("outline");
    expect(
      ["links", "outline", "metadata", "related"].map(
        (id) => by_id.get(id)?.requires_note,
      ),
    ).toEqual([true, true, true, true]);
    expect(by_id.get("assistant")?.requires_note).toBe(false);
  });
});

describe("location_views", () => {
  it("lists each location's default views in order", () => {
    expect(ids_in("secondary", input())).toEqual([
      "assistant",
      "links",
      "outline",
      "metadata",
      "related",
    ]);
    expect(ids_in("panel", input())).toEqual([
      "terminal",
      "problems",
      "lsp_results",
      "query",
      "trust",
    ]);
  });

  it("moves a view out of its default location and appends it to the new one", () => {
    const view_input = input({ assistant: "panel", explorer: "secondary" });
    expect(ids_in("secondary", view_input)).toEqual([
      "links",
      "outline",
      "metadata",
      "related",
      "explorer",
    ]);
    expect(ids_in("panel", view_input)).toEqual([
      "terminal",
      "problems",
      "lsp_results",
      "query",
      "trust",
      "assistant",
    ]);
    expect(ids_in("primary", view_input)).not.toContain("explorer");
  });

  it("orders primary views by the sidebar views config and drops hidden ones", () => {
    const view_input = input(
      { links: "primary" },
      {
        sidebar_views_config: [
          { id: "tags", visible: true },
          { id: "explorer", visible: true },
          { id: "starred", visible: false },
        ],
      },
    );
    const ids = ids_in("primary", view_input);
    expect(ids.indexOf("tags")).toBeLessThan(ids.indexOf("explorer"));
    expect(ids).not.toContain("starred");
    expect(ids.at(-1)).toBe("links");
  });

  it("ignores the hidden flag outside the primary side bar", () => {
    const view_input = input(
      { starred: "secondary" },
      { sidebar_views_config: [{ id: "starred", visible: false }] },
    );
    expect(ids_in("secondary", view_input)).toContain("starred");
  });

  it("drops vault-only views in folder mode wherever they live", () => {
    const view_input = input(
      { tags: "panel" },
      { vault_mode: false, dynamic_sidebar_views: [PLUGIN] },
    );
    expect(ids_in("primary", view_input)).toEqual(["explorer"]);
    expect(ids_in("panel", view_input)).not.toContain("tags");
  });

  it("includes a plugin view wherever the user moved it", () => {
    const view_input = input(
      { [PLUGIN.id]: "secondary" },
      { dynamic_sidebar_views: [PLUGIN] },
    );
    expect(ids_in("secondary", view_input).at(-1)).toBe(PLUGIN.id);
    expect(ids_in("primary", view_input)).not.toContain(PLUGIN.id);
  });
});

describe("reconcile_location", () => {
  it("keeps an active view that is still in the location", () => {
    expect(reconcile_location("links", ["assistant", "links"])).toBeNull();
  });

  it("falls back to the first view when the active view left", () => {
    expect(reconcile_location("assistant", ["links", "outline"])).toEqual({
      active_view: "links",
      close: false,
    });
  });

  it("closes the location when its last view left", () => {
    expect(reconcile_location("terminal", [])).toEqual({
      active_view: null,
      close: true,
    });
  });

  it("leaves an already-empty location alone so it can be toggled open", () => {
    expect(reconcile_location(null, [])).toBeNull();
  });

  it("activates the first view when a view arrives in an empty location", () => {
    expect(reconcile_location(null, ["outline"])).toEqual({
      active_view: "outline",
      close: false,
    });
  });
});
