/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
vi.mock(
  "$lib/components/ui/context-menu",
  async () => import("../../../helpers/ui_stubs/context_menu_full"),
);
import {
  make_tree_node,
  mock_tree_viewport,
  render_tree,
} from "../../../helpers/file_tree_harness";
import { note_meta } from "../../../helpers/open_note_rename_harness";
import type { FlatTreeNode } from "$lib/shared/types/filetree";

const cleanups: (() => void)[] = [];

afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()?.();
});

function render_menu(node: FlatTreeNode) {
  const on_set_note_property =
    vi.fn<(path: string, key: string, value: string) => void>();
  cleanups.push(mock_tree_viewport(300));
  const view = render_tree({ nodes: [node], on_set_note_property });
  cleanups.push(() => {
    view.cleanup();
  });
  expect(view.row(node.path)).not.toBeNull();
  const has_text = (text: string) =>
    [...view.target.querySelectorAll("span")].some(
      (span) => span.textContent.trim() === text,
    );
  const color_button = [
    ...view.target.querySelectorAll<HTMLElement>("button"),
  ].find((button) => button.textContent.trim() === "blue");
  return { has_text, color_button, on_set_note_property };
}

describe("the Color and Icon menu items", () => {
  it("set the property of a Markdown note", () => {
    const { has_text, color_button, on_set_note_property } = render_menu(
      make_tree_node("demo.md"),
    );

    expect(has_text("Color")).toBe(true);
    expect(has_text("Icon")).toBe(true);
    color_button?.click();
    expect(on_set_note_property.mock.calls).toEqual([
      ["demo.md", "color", "blue"],
    ]);
  });

  it.each(["image.png", "data.json"])(
    "are absent for the listed file %s",
    (path) => {
      const { has_text } = render_menu(make_tree_node(path));

      expect(has_text("Color")).toBe(false);
      expect(has_text("Icon")).toBe(false);
    },
  );

  it.each(["LICENSE", "report.docx"])(
    "are absent for %s after it was opened as a note",
    (path) => {
      const { has_text } = render_menu({
        ...make_tree_node(path),
        note: note_meta(path),
        file_meta: null,
      });

      expect(has_text("Copy File Path")).toBe(true);
      expect(has_text("Color")).toBe(false);
      expect(has_text("Icon")).toBe(false);
    },
  );

  it("stay on a folder that has a folder note", () => {
    const { has_text } = render_menu({
      ...make_tree_node("docs", { is_folder: true }),
      folder_note: note_meta("docs/docs.md"),
    });

    expect(has_text("Folder Color")).toBe(true);
    expect(has_text("Folder Icon")).toBe(true);
  });
});
