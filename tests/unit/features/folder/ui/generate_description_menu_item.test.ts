/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
vi.mock(
  "$lib/components/ui/context-menu",
  async () => import("../../../helpers/ui_stubs/context_menu"),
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

function render_menu_item(node: FlatTreeNode) {
  const on_generate_description = vi.fn<(path: string) => void>();
  cleanups.push(mock_tree_viewport(300));
  const view = render_tree({ nodes: [node], on_generate_description });
  cleanups.push(() => {
    view.cleanup();
  });
  expect(view.row(node.path)).not.toBeNull();
  const item = [...view.target.querySelectorAll<HTMLElement>("button")].find(
    (button) => button.textContent?.trim() === "Generate Description",
  );
  return { item, on_generate_description };
}

describe("the Generate Description menu item", () => {
  it("runs on a Markdown note", () => {
    const { item, on_generate_description } = render_menu_item(
      make_tree_node("demo.md"),
    );

    item?.click();

    expect(on_generate_description.mock.calls).toEqual([["demo.md"]]);
  });

  it.each(["image.png", "data.json", "doc.pdf"])(
    "is absent for the listed file %s",
    (path) => {
      expect(render_menu_item(make_tree_node(path)).item).toBeUndefined();
    },
  );

  it.each(["LICENSE", "report.docx"])(
    "is absent for %s after it was opened as a note",
    (path) => {
      const node = {
        ...make_tree_node(path),
        note: note_meta(path),
        file_meta: null,
      };

      expect(render_menu_item(node).item).toBeUndefined();
    },
  );
});
