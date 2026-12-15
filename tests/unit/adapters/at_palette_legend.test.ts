/** @vitest-environment jsdom */
import { describe, it, expect, vi } from "vitest";
import {
  render_dropdown,
  at_palette_insert_text,
  selected_row_position,
} from "$lib/features/editor/adapters/at_palette_plugin";
import type { AtPaletteItem } from "$lib/features/editor/adapters/at_palette_types";

function render(items: AtPaletteItem[], active_prefix: "all" | "headings") {
  const dropdown = document.createElement("div");
  render_dropdown(dropdown, items, 0, active_prefix, vi.fn());
  return dropdown;
}

describe("at palette dropdown", () => {
  it("renders the legend when a prefix query matched nothing", () => {
    const dropdown = render([], "headings");

    expect(dropdown.querySelector(".AtPalette__legend")).not.toBeNull();
    expect(dropdown.querySelectorAll(".AtPalette__item")).toHaveLength(0);
  });

  it("marks the active prefix chip", () => {
    const dropdown = render([], "headings");
    const active = dropdown.querySelector(
      ".AtPalette__legend-chip--active .AtPalette__legend-key",
    );

    expect(active?.textContent).toBe("#");
  });

  it("still renders items alongside the legend", () => {
    const dropdown = render(
      [{ category: "tags", tag: "project", count: 3 }],
      "all",
    );

    expect(dropdown.querySelectorAll(".AtPalette__item")).toHaveLength(1);
    expect(dropdown.querySelector(".AtPalette__legend")).not.toBeNull();
  });

  const TWO_SECTIONS: AtPaletteItem[] = [
    { category: "tags", tag: "project", count: 3 },
    { category: "headings", text: "Plan", note_path: "a.md", level: 2 },
  ];

  it("counts the section headers above the selected row", () => {
    const dropdown = document.createElement("div");
    const list = render_dropdown(dropdown, TWO_SECTIONS, 1, "all", vi.fn());

    expect(selected_row_position(list)).toBe(3);
    expect(list.children.item(3)?.textContent).toContain("Plan");
  });

  it("keeps the list's scroll position when the rows re-render", () => {
    const dropdown = document.createElement("div");
    const first = render_dropdown(dropdown, TWO_SECTIONS, 0, "all", vi.fn());
    first.scrollTop = 111;

    const second = render_dropdown(dropdown, TWO_SECTIONS, 1, "all", vi.fn());

    expect(second).not.toBe(first);
    expect(second.scrollTop).toBe(111);
  });
});

describe("at_palette_insert_text", () => {
  it("inserts a heading link without a visible .md extension", () => {
    expect(
      at_palette_insert_text({
        category: "headings",
        text: "Heading",
        note_path: "folder/note.md",
        level: 2,
      }),
    ).toBe("[[folder/note#Heading]]");
  });

  it("inserts a note link without a visible .md extension", () => {
    expect(
      at_palette_insert_text({
        category: "notes",
        title: "Note",
        path: "folder/note.md",
        kind: "existing",
      }),
    ).toBe("[[folder/note]]");
  });

  it("returns null for commands so the trigger is only deleted", () => {
    expect(
      at_palette_insert_text({
        category: "commands",
        id: "note.save",
        label: "Save",
        description: "Save the note",
        icon: "save",
      }),
    ).toBeNull();
  });
});
