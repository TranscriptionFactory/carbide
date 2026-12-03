import { describe, expect, it } from "vitest";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type {
  ViewLocations,
  WorkbenchLocation,
} from "$lib/app/workbench/workbench_location";

function ui_with_locations(view_locations: ViewLocations): UIStore {
  const ui = new UIStore();
  ui.editor_settings = { ...ui.editor_settings, view_locations };
  return ui;
}

function layout(ui: UIStore) {
  return {
    primary: [ui.is_location_open("primary"), ui.active_view("primary")],
    secondary: [ui.is_location_open("secondary"), ui.active_view("secondary")],
    panel: [ui.is_location_open("panel"), ui.active_view("panel")],
  };
}

describe("view_location defaults", () => {
  it.each<[string, WorkbenchLocation]>([
    ["explorer", "primary"],
    ["graph", "primary"],
    ["tasks", "primary"],
    ["canvases", "primary"],
    ["acme:panel", "primary"],
    ["assistant", "secondary"],
    ["links", "secondary"],
    ["outline", "secondary"],
    ["metadata", "secondary"],
    ["related", "secondary"],
    ["terminal", "panel"],
    ["problems", "panel"],
    ["lsp_results", "panel"],
    ["query", "panel"],
    ["trust", "panel"],
  ])("%s defaults to %s", (id, location) => {
    expect(new UIStore().view_location(id)).toBe(location);
  });
});

describe("view_location overrides", () => {
  it("reads the stored location of a moved view", () => {
    const ui = ui_with_locations({ assistant: "panel", explorer: "secondary" });
    expect(ui.view_location("assistant")).toBe("panel");
    expect(ui.view_location("explorer")).toBe("secondary");
    expect(ui.view_location("links")).toBe("secondary");
  });

  it("falls back to the default for an invalid stored location", () => {
    const ui = ui_with_locations({
      terminal: "left" as WorkbenchLocation,
    });
    expect(ui.view_location("terminal")).toBe("panel");
  });
});

describe("initial layout", () => {
  it("opens primary on explorer and secondary on outline, panel closed", () => {
    expect(layout(new UIStore())).toEqual({
      primary: [true, "explorer"],
      secondary: [true, "outline"],
      panel: [false, "terminal"],
    });
  });

  it("reset_for_new_vault restores the secondary side bar default", () => {
    const ui = new UIStore();
    ui.show_view("links");
    ui.set_location_open("secondary", false);
    ui.reset_for_new_vault();
    expect(layout(ui).secondary).toEqual([true, "outline"]);
  });
});

describe("show_view / hide_view / toggle_view", () => {
  it("show_view activates the view and opens its location only", () => {
    const ui = new UIStore();
    ui.show_view("problems");
    expect(layout(ui)).toEqual({
      primary: [true, "explorer"],
      secondary: [true, "outline"],
      panel: [true, "problems"],
    });
  });

  it("show_view follows a moved view to its new location", () => {
    const ui = ui_with_locations({ terminal: "secondary" });
    ui.show_view("terminal");
    expect(layout(ui).secondary).toEqual([true, "terminal"]);
    expect(layout(ui).panel).toEqual([false, "terminal"]);
    expect(ui.is_view_visible("terminal")).toBe(true);
  });

  it("hide_view closes the location only when the view is active", () => {
    const ui = new UIStore();
    ui.show_view("links");
    ui.hide_view("outline");
    expect(layout(ui).secondary).toEqual([true, "links"]);
    ui.hide_view("links");
    expect(layout(ui).secondary).toEqual([false, "links"]);
  });

  it("toggle_view flips visibility of a view wherever it lives", () => {
    const ui = ui_with_locations({ outline: "primary" });
    ui.toggle_view("outline");
    expect(ui.is_view_visible("outline")).toBe(true);
    expect(layout(ui).primary).toEqual([true, "outline"]);
    ui.toggle_view("outline");
    expect(ui.is_view_visible("outline")).toBe(false);
    expect(layout(ui).primary).toEqual([false, "outline"]);
  });

  it("is_view_visible is false for an active view in a closed location", () => {
    const ui = new UIStore();
    ui.set_location_open("secondary", false);
    expect(ui.is_view_visible("outline")).toBe(false);
  });

  it("toggle_location leaves the active view in place", () => {
    const ui = new UIStore();
    ui.show_view("tags");
    ui.toggle_location("primary");
    expect(layout(ui).primary).toEqual([false, "tags"]);
    ui.toggle_location("primary");
    expect(layout(ui).primary).toEqual([true, "tags"]);
  });
});
