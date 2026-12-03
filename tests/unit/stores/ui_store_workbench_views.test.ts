import { describe, expect, it } from "vitest";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import type { WorkbenchLocation } from "$lib/app/workbench/workbench_location";
import type { OutlineMode } from "$lib/shared/types/editor_settings";

function ui_with_outline_mode(outline_mode: OutlineMode): UIStore {
  const ui = new UIStore();
  ui.editor_settings = { ...ui.editor_settings, outline_mode };
  return ui;
}

function layout(ui: UIStore) {
  return {
    primary: [ui.is_location_open("primary"), ui.active_view("primary")],
    secondary: [ui.is_location_open("secondary"), ui.active_view("secondary")],
    panel: [ui.is_location_open("panel"), ui.active_view("panel")],
    docked_outline: ui.outline_docked_open,
  };
}

describe("view_location", () => {
  it.each<[string, WorkbenchLocation]>([
    ["explorer", "primary"],
    ["graph", "primary"],
    ["tasks", "primary"],
    ["links", "secondary"],
    ["outline", "secondary"],
    ["metadata", "secondary"],
    ["related", "secondary"],
    ["terminal", "panel"],
    ["problems", "panel"],
    ["lsp_results", "panel"],
    ["query", "panel"],
    ["assistant", "panel"],
    ["trust", "panel"],
  ])("puts %s in %s", (id, location) => {
    expect(new UIStore().view_location(id)).toBe(location);
  });

  it("puts plugin sidebar views in primary", () => {
    expect(new UIStore().view_location("my_plugin:panel")).toBe("primary");
  });
});

describe("locations", () => {
  it("reports each location's open state and active view from the hosts", () => {
    const ui = new UIStore();
    ui.sidebar_open = false;
    ui.sidebar_view = "tags";
    ui.context_rail_open = true;
    ui.context_rail_tab = "related";
    ui.bottom_panel_open = true;
    ui.bottom_panel_tab = "query";

    expect(layout(ui)).toMatchObject({
      primary: [false, "tags"],
      secondary: [true, "related"],
      panel: [true, "query"],
    });
  });

  it.each<WorkbenchLocation>(["primary", "secondary", "panel"])(
    "toggles %s open and closed without changing its active view",
    (location) => {
      const ui = new UIStore();
      const active = ui.active_view(location);
      const initially_open = ui.is_location_open(location);

      ui.toggle_location(location);
      expect(ui.is_location_open(location)).toBe(!initially_open);
      ui.toggle_location(location);
      expect(ui.is_location_open(location)).toBe(initially_open);
      expect(ui.active_view(location)).toBe(active);
    },
  );

  it("closes the docked outline when the secondary location opens", () => {
    const ui = new UIStore();
    ui.outline_docked_open = true;

    ui.set_location_open("secondary", true);

    expect(layout(ui)).toMatchObject({
      secondary: [true, "links"],
      docked_outline: false,
    });
  });

  it("leaves the docked outline alone when the secondary location closes", () => {
    const ui = new UIStore();
    ui.outline_docked_open = true;

    ui.set_location_open("secondary", false);

    expect(ui.outline_docked_open).toBe(true);
  });
});

describe("show_view / hide_view / toggle_view", () => {
  it.each([
    ["graph", "primary"],
    ["metadata", "secondary"],
    ["problems", "panel"],
  ] as const)("show_view(%s) opens %s on that view", (id, location) => {
    const ui = new UIStore();
    ui.set_location_open(location, false);

    ui.show_view(id);

    expect(ui.is_location_open(location)).toBe(true);
    expect(ui.active_view(location)).toBe(id);
    expect(ui.is_view_visible(id)).toBe(true);
  });

  it("shows a plugin view in the primary location", () => {
    const ui = new UIStore();

    ui.show_view("my_plugin:panel");

    expect(layout(ui).primary).toEqual([true, "my_plugin:panel"]);
  });

  it("does not count the active view of a closed location as visible", () => {
    const ui = new UIStore();
    ui.bottom_panel_tab = "terminal";
    ui.bottom_panel_open = false;

    expect(ui.is_view_visible("terminal")).toBe(false);
  });

  it("does not count an inactive view of an open location as visible", () => {
    const ui = new UIStore();
    ui.show_view("problems");

    expect(ui.is_view_visible("terminal")).toBe(false);
  });

  it("hide_view closes the location when the view is active", () => {
    const ui = new UIStore();
    ui.show_view("query");

    ui.hide_view("query");

    expect(layout(ui).panel).toEqual([false, "query"]);
  });

  it("hide_view leaves the location open when another view is active", () => {
    const ui = new UIStore();
    ui.show_view("problems");

    ui.hide_view("terminal");

    expect(layout(ui).panel).toEqual([true, "problems"]);
  });

  it("toggle_view shows a hidden view, then hides it", () => {
    const ui = new UIStore();
    ui.show_view("explorer");

    ui.toggle_view("tags");
    expect(layout(ui).primary).toEqual([true, "tags"]);

    ui.toggle_view("tags");
    expect(layout(ui).primary).toEqual([false, "tags"]);
  });

  it("toggle_view switches an open location to another view without closing it", () => {
    const ui = new UIStore();
    ui.show_view("links");

    ui.toggle_view("related");

    expect(layout(ui).secondary).toEqual([true, "related"]);
  });

  it("shows a secondary view by closing the docked outline", () => {
    const ui = new UIStore();
    ui.outline_docked_open = true;

    ui.show_view("links");

    expect(layout(ui)).toMatchObject({
      secondary: [true, "links"],
      docked_outline: false,
    });
  });
});

describe("outline under outline_mode", () => {
  it("docked: show_view opens the docked pane and closes the rail", () => {
    const ui = ui_with_outline_mode("docked");
    ui.outline_docked_open = false;
    ui.show_view("links");

    ui.show_view("outline");

    expect(layout(ui)).toMatchObject({
      secondary: [false, "links"],
      docked_outline: true,
    });
    expect(ui.is_view_visible("outline")).toBe(true);
  });

  it("docked: visibility follows the docked pane, not the rail tab", () => {
    const ui = ui_with_outline_mode("docked");
    ui.context_rail_open = true;
    ui.context_rail_tab = "outline";
    ui.outline_docked_open = false;

    expect(ui.is_view_visible("outline")).toBe(false);
  });

  it("docked: toggle_view flips the docked pane and leaves a closed rail closed", () => {
    const ui = ui_with_outline_mode("docked");
    ui.outline_docked_open = true;

    ui.toggle_view("outline");
    expect(layout(ui)).toMatchObject({
      secondary: [false, "links"],
      docked_outline: false,
    });

    ui.toggle_view("outline");
    expect(ui.outline_docked_open).toBe(true);
  });

  it("rail: show_view opens the rail on the outline tab", () => {
    const ui = ui_with_outline_mode("rail");

    ui.show_view("outline");

    expect(layout(ui)).toMatchObject({
      secondary: [true, "outline"],
      docked_outline: false,
    });
  });

  it("rail: toggle_view closes the rail when the outline tab is showing", () => {
    const ui = ui_with_outline_mode("rail");
    ui.show_view("outline");

    ui.toggle_view("outline");

    expect(layout(ui).secondary).toEqual([false, "outline"]);
  });
});

describe("set_active_view", () => {
  it.each([
    ["primary", "graph"],
    ["secondary", "related"],
    ["panel", "trust"],
  ] as const)(
    "changes the active %s view without opening the location",
    (location, id) => {
      const ui = new UIStore();
      ui.set_location_open(location, false);

      ui.set_active_view(location, id);

      expect(ui.active_view(location)).toBe(id);
      expect(ui.is_location_open(location)).toBe(false);
    },
  );

  it("keeps an open location open", () => {
    const ui = new UIStore();
    ui.show_view("graph");

    ui.set_active_view("primary", "explorer");

    expect(layout(ui).primary).toEqual([true, "explorer"]);
  });
});
