import { describe, expect, it } from "vitest";
import { Puzzle } from "@lucide/svelte";
import { workbench_views } from "$lib/app/workbench/workbench_views";
import { SIDEBAR_VIEW_REGISTRY } from "$lib/app/sidebar_views";
import {
  BOTTOM_PANEL_TABS,
  CONTEXT_RAIL_TABS,
} from "$lib/app/workbench/workbench_location";

function ids_at(location: string, views = workbench_views()) {
  return views.filter((v) => v.default_location === location).map((v) => v.id);
}

describe("workbench_views", () => {
  it("places every built-in view in the host that shows it today", () => {
    expect(ids_at("primary")).toEqual(SIDEBAR_VIEW_REGISTRY.map((v) => v.id));
    expect(ids_at("secondary")).toEqual([...CONTEXT_RAIL_TABS]);
    expect(ids_at("panel")).toEqual([...BOTTOM_PANEL_TABS]);
  });

  it("gives every view a unique id, a label and an icon", () => {
    const views = workbench_views();

    expect(new Set(views.map((v) => v.id)).size).toBe(views.length);
    for (const view of views) {
      expect(view.label, view.id).not.toBe("");
      expect(view.icon, view.id).toBeDefined();
    }
  });

  it("adds plugin sidebar views as primary views", () => {
    const views = workbench_views([
      { id: "my_plugin:panel", label: "Mine", icon: Puzzle },
    ]);

    expect(views.find((v) => v.id === "my_plugin:panel")).toEqual({
      id: "my_plugin:panel",
      label: "Mine",
      icon: Puzzle,
      default_location: "primary",
    });
  });
});
