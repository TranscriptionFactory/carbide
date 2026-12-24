/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
vi.mock(
  "$lib/components/ui/context-menu",
  async () => import("../../../helpers/ui_stubs/context_menu"),
);
import { filter_filetree } from "$lib/features/folder";
import {
  make_tree_node,
  mock_tree_viewport,
  render_tree,
} from "../../../helpers/file_tree_harness";

const NODES = [
  make_tree_node("closed", { is_folder: true }),
  make_tree_node("readme.md"),
];
const INDEXED = ["closed/budget.md", "closed/deep/budget-2.md", "readme.md"];

let restore_viewport: () => void;
let tree: ReturnType<typeof render_tree>;
const on_start_filter = vi.fn();

beforeEach(() => {
  restore_viewport = mock_tree_viewport(400);
  on_start_filter.mockClear();
  tree = render_tree({
    nodes: NODES,
    on_start_filter,
    filter_nodes: (query: string, collapsed_paths: ReadonlySet<string>) =>
      filter_filetree({
        query,
        collapsed_paths,
        notes: [],
        files: [],
        indexed_paths: INDEXED,
        show_hidden_files: false,
      }),
  });
});

afterEach(() => {
  tree.cleanup();
  restore_viewport();
  document.body.innerHTML = "";
});

const shown = () =>
  [...tree.target.querySelectorAll("[data-tree-id]")].map((row) =>
    row.getAttribute("data-tree-id"),
  );
const shown_row = (path: string) => {
  const row = tree.target.querySelector<HTMLElement>(
    `[data-tree-id="${path}"] [role="treeitem"]`,
  );
  if (!row) throw new Error(`no row for ${path}`);
  return row;
};

async function type_filter(text: string) {
  await tree.focus("readme.md");
  for (const key of text)
    await tree.press_on(shown_row(shown().at(-1) ?? ""), key);
  await vi.waitFor(() => {
    expect(shown()).not.toContain("readme.md");
  });
}

describe("the filter of the explorer", () => {
  it("shows a match in a closed folder, and counts files only", async () => {
    await type_filter("b");

    expect(shown()).toEqual([
      "closed",
      "closed/deep",
      "closed/deep/budget-2.md",
      "closed/budget.md",
    ]);
    expect(
      tree.target.querySelector(".FileTreeFilter__count")?.textContent,
    ).toBe("2");
    expect(on_start_filter).toHaveBeenCalledTimes(1);
  });

  it("opens the match with the keyboard", async () => {
    await type_filter("b");
    const input = tree.filter();
    if (!input) throw new Error("the filter is not open");

    await tree.press_on(input, "ArrowDown");
    await tree.press_on(shown_row("closed/deep/budget-2.md"), "Enter");

    expect(tree.props.on_select_note.mock.calls).toEqual([
      ["closed/deep/budget-2.md"],
    ]);
  });

  it("closes a folder of the result and leaves the folders of the tree", async () => {
    await type_filter("b");

    shown_row("closed").click();
    await tree.settle();

    expect(shown()).toEqual(["closed"]);
    expect(tree.props.on_toggle_folder).not.toHaveBeenCalled();
  });

  it("selects a range from the rows that it shows", async () => {
    await type_filter("b");

    shown_row("closed/budget.md").click();

    const [payload] = tree.props.on_select_item.mock.calls.at(
      -1,
    ) as unknown as [{ ordered_paths: string[] }];
    expect(payload.ordered_paths).toEqual(shown());
  });

  it("tells that no file matches", async () => {
    await type_filter("bzq");

    await vi.waitFor(() => {
      expect(tree.target.textContent).toContain("No file matches this name");
    });
    expect(shown()).toEqual([]);
  });
});
