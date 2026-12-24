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
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { filter_filetree } from "$lib/features/folder";
import {
  make_tree_node,
  mock_tree_viewport,
  render_tree,
} from "../../../helpers/file_tree_harness";
import {
  open_moving_vault,
  type MovingVault,
} from "../../../helpers/moving_vault_harness";

const FILES = ["a/draft1.md", "a/other.md", "b/draft2.md", "b/other.md"];
const on_request_delete_items = vi.fn();

let restore_viewport: () => void;
let ws: MovingVault;
let tree: ReturnType<typeof render_tree>;

beforeEach(async () => {
  restore_viewport = mock_tree_viewport(400);
  on_request_delete_items.mockClear();
  ws = await open_moving_vault({});
  tree = render_tree({
    nodes: [make_tree_node("readme.md")],
    selected_items: [],
    on_select_item: (payload: unknown) => {
      void ws.run(ACTION_IDS.filetree_select_item, payload);
    },
    on_request_delete_items,
    filter_nodes: (query: string, collapsed_paths: ReadonlySet<string>) =>
      filter_filetree({
        query,
        collapsed_paths,
        notes: [],
        files: [],
        indexed_paths: FILES,
        show_hidden_files: false,
      }),
  });
  await tree.focus("readme.md");
  for (const key of "draft") await tree.press_on(row(rows().at(-1) ?? ""), key);
  await vi.waitFor(() => {
    expect(rows()).toEqual(["a", "a/draft1.md", "b", "b/draft2.md"]);
  });
});

afterEach(() => {
  tree.cleanup();
  ws.close();
  restore_viewport();
  document.body.innerHTML = "";
});

const rows = () =>
  [...tree.target.querySelectorAll<HTMLElement>("[data-tree-id]")].map(
    (row) => row.dataset.treeId ?? "",
  );
const row = (path: string) => {
  const element = tree.target.querySelector<HTMLElement>(
    `[data-tree-id="${path}"] [role="treeitem"]`,
  );
  if (!element) throw new Error(`no row for ${path}`);
  return element;
};
const selection = () => [...ws.stores.ui.selected_items];

async function show_selection() {
  await tree.settle();
  await tree.update({ selected_items: selection() });
}

async function click(path: string, init: MouseEventInit = {}) {
  row(path).focus();
  row(path).dispatchEvent(new MouseEvent("click", { bubbles: true, ...init }));
  await show_selection();
}

const file = (path: string) => ({ path, is_folder: false });

describe("a Shift range in a filtered tree", () => {
  it("takes the files only, and Delete leaves the folders", async () => {
    await click("a/draft1.md");
    await click("b/draft2.md", { shiftKey: true });

    expect(selection()).toEqual(["a/draft1.md", "b/draft2.md"]);
    await tree.press_on(row("b/draft2.md"), "Delete");
    expect(on_request_delete_items.mock.calls).toEqual([
      [[file("a/draft1.md"), file("b/draft2.md")]],
    ]);
  });

  it("that ends on a folder deletes the selected files, not the folder", async () => {
    await click("a/draft1.md");
    await tree.press_on(row("a/draft1.md"), "ArrowDown", { shiftKey: true });
    await show_selection();

    expect(selection()).toEqual(["a/draft1.md"]);
    await tree.press_on(row("b"), "Delete");
    expect(on_request_delete_items.mock.calls).toEqual([
      [[file("a/draft1.md")]],
    ]);
    expect(tree.props.on_request_delete_folder).not.toHaveBeenCalled();
  });

  it("goes on past a folder with the keyboard", async () => {
    await click("a/draft1.md");
    await tree.press_on(row("a/draft1.md"), "ArrowDown", { shiftKey: true });
    await tree.press_on(row("b"), "ArrowDown", { shiftKey: true });
    await show_selection();

    expect(selection()).toEqual(["a/draft1.md", "b/draft2.md"]);
  });

  it("does not stop a click that selects a folder", async () => {
    await click("a/draft1.md");
    await click("b", { ctrlKey: true });

    expect(selection()).toEqual(["a/draft1.md", "b"]);
  });
});
