/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
import { PAGE_SIZE } from "$lib/shared/constants/pagination";
import { clear_folder_filetree_state } from "$lib/features/folder/application/filetree_action_helpers";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_test_vault } from "../../../helpers/test_fixtures";
import { as_vault_id } from "$lib/shared/types/ids";
import { mock_tree_viewport } from "../../../helpers/file_tree_harness";
import { render_refreshable_tree } from "../../../helpers/file_tree_refresh_harness";
import { flushSync } from "../../../helpers/svelte_client_runtime";

const ENTRIES = [
  "docs",
  "docs/a.md",
  "docs/b.md",
  "docs/c.md",
  "docs/sub",
  "docs/sub/deep.md",
  "zoo",
  "zoo/z.md",
  "readme.md",
];

let restore_viewport: () => void;
let tree: Awaited<ReturnType<typeof render_refreshable_tree>>;

beforeEach(async () => {
  restore_viewport = mock_tree_viewport(600);
  tree = await render_refreshable_tree(ENTRIES);
  await tree.expand("docs");
});

afterEach(() => {
  tree.cleanup();
  restore_viewport();
  document.body.innerHTML = "";
});

describe("keyboard focus over a refresh of the file tree", () => {
  it.each(["docs/b.md", "docs", "readme.md"])(
    "keeps the focus on %s when another note is renamed on disk",
    async (path) => {
      await tree.focus(path);
      const row = tree.row(path);
      tree.disk.rename("docs/a.md", "docs/z.md");

      await tree.refresh();

      expect(tree.focused()).toBe(path);
      expect(tree.row(path)).toBe(row);
      expect(tree.visible_paths()).toContain("docs/z.md");
    },
  );

  it("moves with the arrow keys after the refresh", async () => {
    await tree.focus("docs/b.md");
    await tree.refresh();

    await tree.press("ArrowDown");

    expect(tree.focused()).toBe("docs/c.md");
  });

  it("keeps the focus on the last row when rows appear above it", async () => {
    await tree.focus("readme.md");
    tree.disk.paths.add("alpha");
    tree.disk.paths.add("alpha.md");

    await tree.refresh();

    expect(tree.focused()).toBe("readme.md");
  });

  it("keeps the focus on a linked source, which loads after the root", async () => {
    tree.stores.reference.linked_sources = [
      { id: "s1", name: "papers", enabled: true },
    ];
    await tree.refresh();
    await tree.expand("@linked");
    await tree.focus("@linked/papers");

    await tree.refresh();

    expect(tree.focused()).toBe("@linked/papers");
  });

  it("does not take the focus back after it left the tree", async () => {
    await tree.focus("docs/b.md");
    tree.disk.remove("docs/b.md");
    await tree.refresh();
    tree.row("docs/c.md").blur();
    tree.disk.paths.add("docs/b.md");

    await tree.refresh();

    expect(document.activeElement).toBe(document.body);
  });

  it("goes to the row that takes the place of a note that is gone", async () => {
    await tree.focus("docs/b.md");
    tree.disk.remove("docs/b.md");

    await tree.refresh();

    expect(tree.focused()).toBe("docs/c.md");
  });

  it("goes to the row that takes the place of a note renamed on disk", async () => {
    await tree.focus("docs/b.md");
    tree.disk.rename("docs/b.md", "docs/z.md");

    await tree.refresh();

    expect(tree.focused()).toBe("docs/c.md");
  });

  it("does not leave an input outside the tree", async () => {
    await tree.focus("docs/b.md");
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();
    tree.disk.rename("docs/b.md", "docs/z.md");

    await tree.refresh();

    expect(document.activeElement).toBe(input);
  });

  it("does not take the focus when no tree row has it", async () => {
    await tree.focus("docs/b.md");
    tree.row("docs/b.md").blur();
    tree.disk.remove("docs/b.md");

    await tree.refresh();

    expect(document.activeElement).toBe(document.body);
  });
});

describe("keyboard focus over a rename or a move in the app", () => {
  it("follows the focused note to its new name", async () => {
    await tree.focus("docs/a.md");
    await tree.inline_rename("note", "docs/a.md", "x");
    expect(tree.focused()).toBe("docs/x.md");

    await tree.refresh();
    expect(tree.focused()).toBe("docs/x.md");
  });

  it("follows the focused folder to its new name", async () => {
    await tree.focus("docs");
    await tree.inline_rename("folder", "docs", "papers");
    await tree.refresh();

    expect(tree.focused()).toBe("papers");
    expect(tree.visible_paths()).toContain("papers/a.md");
  });

  it("follows a focused note in a folder that gets a new name", async () => {
    await tree.focus("docs/b.md");
    tree.stores.ui.rename_folder_dialog = {
      ...tree.stores.ui.rename_folder_dialog,
      open: true,
      folder_path: "docs",
      new_name: "papers",
    };
    await tree.run(ACTION_IDS.folder_confirm_rename);
    await tree.refresh();

    expect(tree.focused()).toBe("papers/b.md");
  });

  it("follows a moved note into an open folder", async () => {
    await tree.expand("zoo");
    await tree.focus("docs/a.md");

    await tree.run(ACTION_IDS.filetree_move_items, {
      items: [
        { path: "docs/a.md", is_folder: false },
        { path: "docs/b.md", is_folder: false },
      ],
      target_folder: "zoo",
    });
    await tree.refresh();

    expect(tree.focused()).toBe("zoo/a.md");
  });

  it("stays in the tree when a note moves into a closed folder", async () => {
    await tree.focus("docs/b.md");
    await tree.run(ACTION_IDS.filetree_move_items, {
      items: [{ path: "docs/b.md", is_folder: false }],
      target_folder: "zoo",
    });
    expect(tree.focused()).toBe("docs/c.md");

    await tree.press("ArrowDown");
    const next = tree.focused();
    await tree.expand("zoo");

    expect(next).not.toBeNull();
    expect(tree.focused()).toBe(next);
  });

  it("does not leave an input outside the tree", async () => {
    await tree.focus("docs/a.md");
    const input = document.body.appendChild(document.createElement("input"));
    input.focus();

    await tree.run(ACTION_IDS.filetree_move_items, {
      items: [{ path: "docs/a.md", is_folder: false }],
      target_folder: "zoo",
    });
    await tree.refresh();

    expect(document.activeElement).toBe(input);
  });
});

describe("content of the file tree over a refresh", () => {
  it("shows each visible row in each step of the refresh", async () => {
    const before = tree.visible_paths();
    const seen: string[][] = [];
    const list = tree.list_folder_contents.getMockImplementation();
    tree.list_folder_contents.mockImplementation(async (...args) => {
      flushSync();
      seen.push(tree.visible_paths());
      return (await list?.(...args)) as never;
    });

    await tree.refresh();

    expect(seen.length).toBeGreaterThan(1);
    for (const paths of seen) expect(paths).toEqual(before);
    expect(tree.visible_paths()).toEqual(before);
  });

  it("removes and adds what changed on disk", async () => {
    await tree.expand("docs/sub");
    tree.disk.remove("docs/a.md");
    tree.disk.remove("docs/sub");
    tree.disk.remove("zoo");
    tree.disk.paths.add("docs/new.md");
    tree.disk.paths.add("fresh");

    await tree.refresh();

    expect(tree.visible_paths().sort()).toEqual(
      [
        "docs",
        "docs/b.md",
        "docs/c.md",
        "docs/new.md",
        "fresh",
        "readme.md",
      ].sort(),
    );
    const { notes, folder_paths, files } = tree.stores.notes;
    expect(notes.some((note) => note.path.startsWith("docs/sub"))).toBe(false);
    expect([...folder_paths].sort()).toEqual(["docs", "fresh"]);
    expect(files).toEqual([]);
  });

  it("removes an open folder that is gone when its parent is not loaded", async () => {
    await tree.expand("docs/sub");
    await tree.expand("docs");
    tree.stores.ui.filetree.load_states.delete("docs");
    tree.disk.remove("docs/sub");

    await tree.refresh();
    await tree.expand("docs");

    expect(tree.visible_paths()).not.toContain("docs/sub");
  });

  it("does not load a folder that was never loaded", async () => {
    tree.stores.notes.add_folder_path("zoo/unseen");
    tree.list_folder_contents.mockClear();

    await tree.refresh();

    const loaded = tree.list_folder_contents.mock.calls.map((call) => call[1]);
    expect(loaded.sort()).toEqual(["", "docs"]);
    expect(tree.stores.ui.filetree.load_states.has("zoo")).toBe(false);
    expect(tree.stores.notes.folder_paths).not.toContain("zoo/unseen");
  });

  it("keeps the entries of a vault out of the next vault", async () => {
    tree.list_folder_contents.mockClear();
    tree.list_folder_contents.mockImplementationOnce(() => {
      tree.stores.notes.reset();
      tree.stores.ui.reset_for_new_vault();
      tree.stores.vault.set_vault({
        ...create_test_vault(),
        id: as_vault_id("vault-next"),
      });
      return Promise.resolve(tree.disk.list("", 0, 200));
    });

    await tree.refresh();

    expect(tree.list_folder_contents).toHaveBeenCalledTimes(1);
    expect(tree.visible_paths()).toEqual([]);
  });
});

describe("a refresh after a folder was removed outside the app", () => {
  const requested = () =>
    tree.list_folder_contents.mock.calls.map((call) => call[1]);

  it("does not read the open folder or the open folder in it", async () => {
    await tree.expand("docs/sub");
    await tree.expand("zoo");
    tree.disk.remove("docs");
    tree.list_folder_contents.mockClear();

    await tree.refresh();

    expect(requested()).toEqual(["", "zoo"]);
    expect(tree.visible_paths()).toEqual(["zoo", "zoo/z.md", "readme.md"]);
    expect([...tree.stores.ui.filetree.error_messages]).toEqual([]);
  });

  it("reads an open folder whose parent has a changed list", async () => {
    await tree.expand("docs/sub");
    clear_folder_filetree_state({ stores: tree.stores } as never, "docs");
    tree.list_folder_contents.mockClear();

    await tree.refresh();

    expect(requested()).toContain("docs/sub");
  });

  it("reads an open folder that is after the first page of its parent", async () => {
    for (let i = 0; i < PAGE_SIZE; i += 1) {
      tree.disk.paths.add(`docs/n-${String(i).padStart(4, "0")}.md`);
    }
    tree.disk.paths.add("docs/z-late");
    await tree.refresh();
    tree.stores.notes.add_folder_path("docs/z-late");
    await tree.expand("docs/z-late");
    tree.list_folder_contents.mockClear();

    await tree.refresh();

    expect(requested()).toContain("docs/z-late");
  });
});
