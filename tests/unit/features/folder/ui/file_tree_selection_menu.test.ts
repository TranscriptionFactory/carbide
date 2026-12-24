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
import {
  make_tree_node,
  mock_tree_viewport,
  render_tree,
} from "../../../helpers/file_tree_harness";

const NODES = [
  make_tree_node("docs", { is_folder: true, is_expanded: true }),
  make_tree_node("docs/a.md"),
  make_tree_node("docs/p.pdf"),
  make_tree_node("readme.md"),
  make_tree_node("z.md"),
];

let restore_viewport: () => void;
let tree: ReturnType<typeof render_tree>;
const on_move = vi.fn();
const on_delete = vi.fn();

beforeEach(() => {
  restore_viewport = mock_tree_viewport(300);
  on_move.mockClear();
  on_delete.mockClear();
});

afterEach(() => {
  tree.cleanup();
  restore_viewport();
  document.body.innerHTML = "";
});

function render(selected_items: string[], options = {}) {
  tree = render_tree({
    nodes: NODES,
    selected_items,
    on_toggle_star: vi.fn(),
    on_request_move_items: on_move,
    on_request_delete_items: on_delete,
    ...options,
  });
}

function menu_items(path: string) {
  const row = tree.row(path);
  const wrapper = row?.closest("[data-tree-index]");
  return [...(wrapper?.querySelectorAll<HTMLElement>("button") ?? [])].filter(
    (button) => !row?.contains(button),
  );
}

const labels = (path: string) =>
  menu_items(path).map((button) => button.textContent?.trim());

function click(path: string, label: string) {
  const button = menu_items(path).find(
    (entry) => entry.textContent?.trim() === label,
  );
  if (!button) throw new Error(`no "${label}" in the menu of ${path}`);
  button.click();
}

describe("the menu of a row in a selection of several rows", () => {
  it.each(["docs", "docs/p.pdf", "readme.md"])(
    "has the actions for the selection on %s",
    (path) => {
      render(["docs", "docs/p.pdf", "readme.md"]);

      expect(labels(path)).toEqual([
        "Star 3 items",
        "Move 3 items…",
        "Delete 3 items",
      ]);
      click(path, "Move 3 items…");
      click(path, "Delete 3 items");

      const items = [
        { path: "docs", is_folder: true },
        { path: "docs/p.pdf", is_folder: false },
        { path: "readme.md", is_folder: false },
      ];
      expect(on_move.mock.calls).toEqual([[items]]);
      expect(on_delete.mock.calls).toEqual([[items]]);
    },
  );

  it("moves only the clicked row when that row is not selected", () => {
    render(["docs", "docs/a.md"]);

    click("z.md", "Move to…");

    expect(on_move.mock.calls).toEqual([
      [[{ path: "z.md", is_folder: false }]],
    ]);
  });

  it.each(["docs", "docs/p.pdf", "readme.md"])(
    "has Move for one row: %s",
    (path) => {
      render([path]);

      click(path, "Move to…");

      expect(on_move).toHaveBeenCalledTimes(1);
    },
  );

  it("counts and takes only the rows that the tree shows", () => {
    render(["readme.md", "z.md", "closed/x.md"]);

    expect(labels("z.md")).toContain("Delete 2 items");
  });

  it("offers no move and no delete with a linked note in the selection", () => {
    render(["readme.md", "@linked/zotero/a.md"]);

    expect(labels("readme.md")).toEqual(["Star 2 items"]);
  });

  it("offers no move and no delete where the tree cannot manage files", () => {
    render(["readme.md", "z.md"], {
      on_request_move_items: undefined,
      on_request_delete_items: undefined,
    });

    expect(labels("readme.md")).toEqual(["Star 2 items"]);
  });
});

describe("Delete on a selection of several rows", () => {
  it("deletes the selection and moves the focus to the next row that stays", async () => {
    render(["docs/a.md", "docs/p.pdf"]);
    await tree.focus("docs/a.md");

    await tree.press("Delete");

    expect(on_delete.mock.calls).toEqual([
      [
        [
          { path: "docs/a.md", is_folder: false },
          { path: "docs/p.pdf", is_folder: false },
        ],
      ],
    ]);
    expect(tree.focused()).toBe("readme.md");
  });

  it("deletes one time while the key repeats", async () => {
    render(["readme.md", "z.md"]);
    await tree.focus("readme.md");

    await tree.press("Delete", { repeat: true });

    expect(on_delete).not.toHaveBeenCalled();
  });
});
