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
import SidebarFileTree from "$lib/app/bootstrap/ui/sidebar_file_tree.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { render_with_app_context } from "../../../helpers/render_with_app_context";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  item_at,
  make_note_nodes,
  make_tree_node,
  mock_tree_viewport,
  render_tree,
} from "../../../helpers/file_tree_harness";

const NODES = [
  make_tree_node("docs", { is_folder: true, is_expanded: true }),
  make_tree_node("docs/a.md"),
  make_tree_node("docs/sub", { is_folder: true }),
  make_tree_node("zoo", { is_folder: true, is_expanded: true }),
  make_tree_node("zoo/b.md"),
  make_tree_node("readme.md"),
];

let restore_viewport: () => void;

beforeEach(() => {
  restore_viewport = mock_tree_viewport(300);
});

afterEach(() => {
  restore_viewport();
  document.body.innerHTML = "";
});

describe("file tree keys", () => {
  it("has one tab stop: the open note, else the first row", () => {
    const first = render_tree({ nodes: NODES });
    expect(first.tab_stops()).toEqual(["docs"]);
    first.cleanup();

    const open = render_tree({ nodes: NODES, open_note_path: "zoo/b.md" });
    expect(open.tab_stops()).toEqual(["zoo/b.md"]);
    open.cleanup();
  });

  it.each([
    ["ArrowDown", "docs", "docs/a.md"],
    ["ArrowUp", "docs/a.md", "docs"],
    ["ArrowUp", "docs", "docs"],
    ["ArrowDown", "readme.md", "readme.md"],
    ["Home", "zoo/b.md", "docs"],
    ["End", "docs", "readme.md"],
    ["ArrowRight", "docs", "docs/a.md"],
    ["ArrowRight", "docs/a.md", "docs/a.md"],
    ["ArrowLeft", "docs/sub", "docs"],
    ["ArrowLeft", "zoo/b.md", "zoo"],
    ["ArrowLeft", "readme.md", "readme.md"],
  ])("%s moves the focus from %s to %s", async (key, from, to) => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus(from);

    const event = await tree.press(key);

    expect(tree.focused()).toBe(to);
    expect(tree.tab_stops()).toEqual([to]);
    expect(event.defaultPrevented).toBe(true);
    expect(tree.props.on_toggle_folder).not.toHaveBeenCalled();
    expect(tree.props.on_select_note).not.toHaveBeenCalled();
    tree.cleanup();
  });

  it("selects the row that gets the focus, and extends with Shift", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs");

    await tree.press("ArrowDown");
    await tree.press("ArrowDown", { shiftKey: true });

    expect(
      tree.props.on_select_item.mock.calls.map(([payload]) => [
        payload.path,
        payload.shift_key,
      ]),
    ).toEqual([
      ["docs/a.md", false],
      ["docs/sub", true],
    ]);
    tree.cleanup();
  });

  it.each([
    ["ArrowRight", "docs/sub"],
    ["ArrowLeft", "docs"],
  ])("%s toggles the folder %s and keeps the focus", async (key, folder) => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus(folder);

    await tree.press(key);

    expect(tree.props.on_toggle_folder.mock.calls).toEqual([[folder]]);
    expect(tree.props.on_select_folder).not.toHaveBeenCalled();
    expect(tree.focused()).toBe(folder);
    tree.cleanup();
  });

  it.each(["ctrlKey", "metaKey", "altKey"])(
    "leaves the arrow keys with %s to the hotkeys",
    async (modifier) => {
      const tree = render_tree({ nodes: NODES });
      await tree.focus("docs");

      const event = await tree.press("ArrowDown", { [modifier]: true });

      expect(event.defaultPrevented).toBe(false);
      expect(tree.focused()).toBe("docs");
      tree.cleanup();
    },
  );

  it("reaches a row that is not on the screen", async () => {
    const tree = render_tree({ nodes: make_note_nodes(500) });
    await tree.focus("n-000.md");
    expect(tree.row("n-499.md")).toBeNull();

    await tree.press("End");
    expect(tree.focused()).toBe("n-499.md");
    expect(tree.viewport().scrollTop).toBeGreaterThan(0);

    await tree.press("Home");
    expect(tree.focused()).toBe("n-000.md");
    tree.cleanup();
  });

  it("keeps the focused row in the page when the user scrolls away", async () => {
    const tree = render_tree({ nodes: make_note_nodes(500) });
    await tree.focus("n-000.md");

    await tree.scroll_to(6000);

    expect(tree.row("n-200.md")).not.toBeNull();
    expect(tree.focused()).toBe("n-000.md");
    await tree.press("ArrowDown");
    expect(tree.focused()).toBe("n-001.md");
    tree.cleanup();
  });

  it("skips the row that loads more entries", async () => {
    const nodes = [
      make_tree_node("docs", { is_folder: true, is_expanded: true }),
      make_tree_node("docs/a.md"),
      make_tree_node("docs/__more__", { is_load_more: true }),
      make_tree_node("readme.md"),
    ];
    const tree = render_tree({ nodes });
    await tree.focus("docs/a.md");

    await tree.press("ArrowDown");
    expect(tree.focused()).toBe("readme.md");
    await tree.press("ArrowUp");
    expect(tree.focused()).toBe("docs/a.md");
    tree.cleanup();
  });

  it("Space opens the row once and does not start the filter", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs/a.md");

    await tree.press(" ");

    expect(tree.props.on_select_note.mock.calls).toEqual([["docs/a.md"]]);
    expect(tree.filter()).toBeNull();
    tree.cleanup();
  });

  it("Enter on the arrow of a folder toggles it one time", () => {
    const tree = render_tree({ nodes: NODES });
    const toggle = item_at(tree.row("docs/sub")?.querySelectorAll("button"), 0);

    toggle.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );

    expect(tree.props.on_toggle_folder).toHaveBeenCalledTimes(1);
    expect(toggle.tabIndex).toBe(-1);
    tree.cleanup();
  });
});

describe("file tree rename and delete keys", () => {
  it.each([
    ["docs", "folder", "docs"],
    ["docs/a.md", "note", "a.md"],
  ])("F2 on %s starts the inline rename", async (path, kind, name) => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus(path);

    await tree.press("F2");

    expect(tree.execute.mock.calls).toEqual([
      [ACTION_IDS.file_start_inline_rename, kind, path, name],
    ]);
    tree.cleanup();
  });

  it("returns the focus to the row when the inline rename is canceled", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs/a.md");
    tree.ui.inline_rename = {
      kind: "note",
      path: "docs/a.md",
      draft: "a.md",
      error: null,
    };
    await tree.update({});
    expect(document.activeElement).toBeInstanceOf(HTMLInputElement);

    tree.ui.inline_rename = null;
    await tree.update({});

    expect(tree.focused()).toBe("docs/a.md");
    tree.cleanup();
  });

  it("F2 and Delete on a document use its file actions", async () => {
    const tree = render_tree({
      nodes: [make_tree_node("paper.pdf"), make_tree_node("readme.md")],
    });
    await tree.focus("paper.pdf");

    await tree.press("F2");
    await tree.press("Delete");

    expect(tree.execute.mock.calls).toEqual([
      [ACTION_IDS.file_request_rename, "paper.pdf"],
      [ACTION_IDS.file_request_delete, "paper.pdf"],
    ]);
    tree.cleanup();
  });

  it.each([
    ["docs/a.md", "docs/sub"],
    ["readme.md", "zoo/b.md"],
  ])(
    "Delete on the note %s deletes it and focuses %s",
    async (path, neighbor) => {
      const tree = render_tree({ nodes: NODES });
      await tree.focus(path);

      await tree.press("Delete");

      expect(
        tree.props.on_request_delete.mock.calls.map(([note]) => note.path),
      ).toEqual([path]);
      expect(tree.focused()).toBe(neighbor);
      tree.cleanup();
    },
  );

  it("Delete on a folder focuses the next row outside the folder", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs");

    await tree.press("Delete");

    expect(tree.props.on_request_delete_folder.mock.calls).toEqual([["docs"]]);
    expect(tree.focused()).toBe("zoo");
    tree.cleanup();
  });

  it("ignores Delete while the key is held down", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs/a.md");

    await tree.press("Delete", { repeat: true });

    expect(tree.props.on_request_delete).not.toHaveBeenCalled();
    tree.cleanup();
  });

  it.each(["F2", "Delete"])(
    "%s does nothing on a linked row, a multiple selection, or a tree without these actions",
    async (key) => {
      const linked = render_tree({ nodes: [make_tree_node("@linked/s/x.md")] });
      await linked.focus("@linked/s/x.md");
      await linked.press(key);

      const multiple = render_tree({
        nodes: NODES,
        selected_items: ["docs/a.md", "readme.md"],
      });
      await multiple.focus("docs/a.md");
      await multiple.press(key);

      const starred = render_tree({
        nodes: NODES,
        on_request_rename: undefined,
        on_request_delete: undefined,
      });
      await starred.focus("docs/a.md");
      await starred.press(key);

      for (const tree of [linked, multiple, starred]) {
        expect(tree.execute).not.toHaveBeenCalled();
        expect(tree.props.on_request_delete).not.toHaveBeenCalled();
        tree.cleanup();
      }
    },
  );
});

describe("file tree focus when the rows change", () => {
  const without = (...paths: string[]) =>
    NODES.filter((node) => !paths.includes(node.path));

  it.each([
    ["docs/a.md", "docs/sub"],
    ["readme.md", "zoo/b.md"],
  ])(
    "keeps the ring and the active row on one row after %s is deleted",
    async (path, neighbor) => {
      const tree = render_tree({ nodes: NODES });
      await tree.focus(path);
      await tree.press("Delete");

      await tree.update({ nodes: without(path) });

      expect(tree.focused()).toBe(neighbor);
      expect(tree.tab_stops()).toEqual([neighbor]);
      tree.cleanup();
    },
  );

  it("Enter and the next Delete act on the row with the ring", async () => {
    const nodes = ["a.md", "b.md", "c.md", "d.md"].map((path) =>
      make_tree_node(path),
    );
    const tree = render_tree({ nodes });
    await tree.focus("a.md");
    await tree.press("Delete");
    await tree.update({ nodes: nodes.slice(1) });

    await tree.press("Enter");
    await tree.press("Delete");
    await tree.update({ nodes: nodes.slice(2) });

    expect(tree.props.on_select_note.mock.calls).toEqual([["b.md"]]);
    expect(
      tree.props.on_request_delete.mock.calls.map(([note]) => note.path),
    ).toEqual(["a.md", "b.md"]);
    expect(tree.focused()).toBe("c.md");
    tree.cleanup();
  });

  it("follows its row when rows appear and go away above it", async () => {
    const tree = render_tree({ nodes: without("docs/a.md") });
    await tree.focus("zoo/b.md");

    await tree.update({ nodes: NODES });
    expect(tree.focused()).toBe("zoo/b.md");

    await tree.update({ nodes: without("docs/a.md", "docs/sub") });
    expect(tree.focused()).toBe("zoo/b.md");
    expect(tree.tab_stops()).toEqual(["zoo/b.md"]);
    tree.cleanup();
  });

  it("follows its row when one row replaces another above it", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("zoo/b.md");

    await tree.update({
      nodes: [make_tree_node("aaa.md"), ...without("docs/sub")],
    });

    expect(tree.focused()).toBe("zoo/b.md");
    tree.cleanup();
  });

  it.each([
    ["docs/a.md", "docs/sub"],
    ["readme.md", "zoo/b.md"],
  ])(
    "moves to a neighbor when the focused row %s goes away",
    async (path, neighbor) => {
      const tree = render_tree({ nodes: NODES });
      await tree.focus(path);

      await tree.update({ nodes: without(path) });

      expect(tree.focused()).toBe(neighbor);
      expect(tree.tab_stops()).toEqual([neighbor]);
      tree.cleanup();
    },
  );

  it("does not take the focus from outside the tree", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs/a.md");
    const outside = document.body.appendChild(document.createElement("input"));
    outside.focus();

    await tree.update({ nodes: without("docs/a.md") });

    expect(document.activeElement).toBe(outside);
    tree.cleanup();
  });
});

describe("file tree filter as type-ahead", () => {
  // WebKit keeps the text selection in the note while a row has the focus, so
  // the default action of the key would change the note.
  it.each(["x", "X", "é", "Backspace"])(
    "keeps %s on a row out of the open note",
    async (key) => {
      const tree = render_tree({ nodes: NODES });
      await tree.focus("docs");

      const event = await tree.press(key);

      expect(event.defaultPrevented).toBe(true);
      expect(tree.filter()?.value ?? null).toBe(
        key === "Backspace" ? null : key,
      );
      tree.cleanup();
    },
  );

  it("keeps each letter that arrives before the filter has the focus", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs");
    const row = document.activeElement;
    if (!row) throw new Error("no focused row");

    const events = [
      await tree.press_on(row, "r"),
      await tree.press_on(row, "e"),
    ];

    expect(events.map((event) => event.defaultPrevented)).toEqual([true, true]);
    expect(tree.filter()?.value).toBe("re");
    tree.cleanup();
  });

  it("leaves a typed letter in the filter field to the field", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs");
    await tree.press("r");
    const filter = tree.filter();
    if (!filter) throw new Error("the filter did not open");

    const letter = await tree.press_on(filter, "e");
    const backspace = await tree.press_on(filter, "Backspace");

    expect(letter.defaultPrevented).toBe(false);
    expect(backspace.defaultPrevented).toBe(false);
    tree.cleanup();
  });

  it("leaves the keys of a composition to the input method", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs");

    const letter = await tree.press("k", { isComposing: true });
    const backspace = await tree.press("Backspace", { isComposing: true });

    expect(letter.defaultPrevented).toBe(false);
    expect(backspace.defaultPrevented).toBe(false);
    expect(tree.filter()).toBeNull();
    tree.cleanup();
  });

  it.each(["ctrlKey", "metaKey", "altKey"])(
    "leaves a letter and Backspace with %s to the hotkeys",
    async (modifier) => {
      const tree = render_tree({ nodes: NODES });
      await tree.focus("docs");

      const letter = await tree.press("p", { [modifier]: true });
      const backspace = await tree.press("Backspace", { [modifier]: true });

      expect(letter.defaultPrevented).toBe(false);
      expect(backspace.defaultPrevented).toBe(false);
      expect(tree.filter()).toBeNull();
      tree.cleanup();
    },
  );

  it("ArrowDown goes to the first match, and Escape shows each row again", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs");
    await tree.press("r");
    const filter = tree.filter();
    if (!filter) throw new Error("the filter did not open");

    await tree.press_on(filter, "ArrowDown");

    expect(tree.focused()).toBe("readme.md");
    expect(tree.row("docs/a.md")).toBeNull();

    await tree.press("Escape");
    expect(tree.filter()).toBeNull();
    expect(tree.focused()).toBe("readme.md");
    expect(tree.row("docs/a.md")).not.toBeNull();
    tree.cleanup();
  });
});

describe("file tree reveal", () => {
  it("scrolls to the revealed note", async () => {
    const tree = render_tree({ nodes: make_note_nodes(500) });
    expect(tree.row("n-300.md")).toBeNull();

    await tree.update({ revealed_note_path: "n-300.md" });

    expect(tree.is_in_view("n-300.md")).toBe(true);
    tree.cleanup();
  });

  it("scrolls when the row of the note appears later", async () => {
    const nodes = make_note_nodes(500);
    const tree = render_tree({
      nodes: nodes.slice(0, 100),
      revealed_note_path: "n-300.md",
    });
    expect(tree.viewport().scrollTop).toBe(0);

    await tree.update({ nodes });

    expect(tree.is_in_view("n-300.md")).toBe(true);
    tree.cleanup();
  });

  it("scrolls again after a new reveal of the same note, but not for other changes", async () => {
    const nodes = make_note_nodes(500);
    const tree = render_tree({ nodes });
    await tree.update({ revealed_note_path: "n-300.md" });
    await tree.scroll_to(0);

    await tree.update({ nodes: [...nodes] });
    expect(tree.viewport().scrollTop).toBe(0);

    await tree.update({ revealed_note_path: "" });
    await tree.update({ revealed_note_path: "n-300.md" });
    expect(tree.is_in_view("n-300.md")).toBe(true);
    tree.cleanup();
  });

  it("does not scroll to an old revealed note when the tree is shown again", async () => {
    const nodes = make_note_nodes(500);
    const first = render_tree({ nodes });
    first.ui.set_filetree_revealed_note_path("n-300.md");
    await first.update({ revealed_note_path: "n-300.md" });
    expect(first.is_in_view("n-300.md")).toBe(true);
    expect(first.ui.filetree_revealed_note_path).toBe("n-300.md");

    first.cleanup();

    expect(first.ui.filetree_revealed_note_path).toBe("");
  });

  it("keeps a reveal that the tree did not show yet", () => {
    const tree = render_tree({
      nodes: make_note_nodes(10),
      revealed_note_path: "n-300.md",
    });
    tree.ui.set_filetree_revealed_note_path("n-300.md");

    tree.cleanup();

    expect(tree.ui.filetree_revealed_note_path).toBe("n-300.md");
  });

  it("clears a filter that hides the revealed note", async () => {
    const tree = render_tree({ nodes: NODES });
    await tree.focus("docs");
    await tree.press("r");
    const filter = tree.filter();
    if (!filter) throw new Error("the filter did not open");
    await tree.press_on(filter, "ArrowDown");
    expect(tree.row("docs/a.md")).toBeNull();

    await tree.update({ revealed_note_path: "docs/a.md" });

    expect(tree.filter()).toBeNull();
    expect(tree.is_in_view("docs/a.md")).toBe(true);
    tree.cleanup();
  });
});

describe("folder menu", () => {
  it("New Note in the sidebar creates a note for the folder of the menu", () => {
    const execute = vi.fn().mockResolvedValue(undefined);
    const view = render_with_app_context(SidebarFileTree, {
      app_context: {
        action_registry: { execute },
        services: {},
        stores: {
          ui: new UIStore(),
          notes: new NotesStore(),
          editor: new EditorStore(),
          vault: new VaultStore(),
          git: { enabled: false, changed_files: [] },
        },
      } as never,
      props: { nodes: [make_tree_node("docs", { is_folder: true })] },
    });
    const menu_item = [...view.target.querySelectorAll("button")].filter(
      (button) => button.textContent?.trim() === "New Note",
    );

    item_at(menu_item, 0).click();

    expect(execute.mock.calls).toEqual([[ACTION_IDS.note_create, "docs"]]);
    view.cleanup();
  });

  it("New Note gives the folder of the menu", () => {
    const tree = render_tree({ nodes: NODES });
    const menu_item = [
      ...tree.target.querySelectorAll<HTMLButtonElement>("button"),
    ].filter((button) => button.textContent?.trim() === "New Note");

    item_at(menu_item, 1).click();

    expect(tree.props.on_request_create_note.mock.calls).toEqual([
      ["docs/sub"],
    ]);
    tree.cleanup();
  });
});
