/** @vitest-environment jsdom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { tick } from "svelte";
vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);
import FileTreeRow from "$lib/features/folder/ui/file_tree_row.svelte";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { make_tree_node } from "../../../helpers/file_tree_harness";
import { render_with_app_context } from "../../../helpers/render_with_app_context";
import { flushSync } from "../../../helpers/svelte_client_runtime";

type Point = { x: number; y: number };

const OPENED_AT: Point = { x: 100, y: 100 };

function pointer(type: string, { x, y }: Point, button: number, buttons = 0) {
  const event = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
    button,
    buttons,
  });
  return Object.defineProperties(event, {
    pointerType: { value: "mouse" },
    pointerId: { value: 1 },
  });
}

let cleanup: (() => void) | null = null;

afterEach(() => {
  cleanup?.();
  cleanup = null;
  document.body.innerHTML = "";
});

async function settle() {
  flushSync();
  await tick();
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
}

async function open_menu(path: string, is_folder = false) {
  const on_delete = vi.fn();
  const view = render_with_app_context(FileTreeRow as never, {
    app_context: {
      action_registry: { execute: vi.fn() } as never,
      stores: { ui: new UIStore() } as never,
    },
    props: {
      node: make_tree_node(path, { is_folder }),
      is_selected: false,
      on_toggle_folder: vi.fn(),
      on_select_note: vi.fn(),
      on_select_folder: vi.fn(),
      on_retry_load: vi.fn(),
      on_retry_load_more: vi.fn(),
      on_request_delete: on_delete,
      on_request_delete_folder: on_delete,
    } as never,
  });
  cleanup = () => {
    view.cleanup();
  };
  const row = view.target.querySelector("[role='treeitem']");
  if (!row) throw new Error("the row is not rendered");
  row.dispatchEvent(pointer("pointerdown", OPENED_AT, 2, 2));
  row.dispatchEvent(pointer("contextmenu", OPENED_AT, 2, 2));
  await settle();
  const item = [
    ...document.querySelectorAll<HTMLElement>("[role='menuitem']"),
  ].find((entry) => entry.textContent?.trim() === "Delete");
  if (!item) throw new Error("the menu has no Delete item");
  return { item, on_delete };
}

describe("the release of the press that opens the menu of a tree row", () => {
  it.each([
    ["note", "docs/a.md", false],
    ["folder", "docs", true],
  ])("runs no item of a %s", async (_kind, path, is_folder) => {
    const { item, on_delete } = await open_menu(path, is_folder);

    item.dispatchEvent(pointer("pointerup", OPENED_AT, 2));
    await settle();

    expect(on_delete).not.toHaveBeenCalled();
    expect(item.isConnected).toBe(true);
  });

  it("runs no item after a tremble of the hand", async () => {
    const { item, on_delete } = await open_menu("docs/a.md");

    item.dispatchEvent(pointer("pointermove", OPENED_AT, -1, 2));
    item.dispatchEvent(pointer("pointerup", { x: 101, y: 102 }, 2));

    expect(on_delete).not.toHaveBeenCalled();
  });

  it("runs no item for Ctrl and the left button on macOS", async () => {
    const { item, on_delete } = await open_menu("docs/a.md");

    item.dispatchEvent(pointer("pointerup", OPENED_AT, 0));

    expect(on_delete).not.toHaveBeenCalled();
  });

  it("runs the item at the end of a drag", async () => {
    const { item, on_delete } = await open_menu("docs/a.md");

    item.dispatchEvent(pointer("pointermove", OPENED_AT, -1, 2));
    item.dispatchEvent(pointer("pointerup", { x: 104, y: 130 }, 2));

    expect(on_delete).toHaveBeenCalledTimes(1);
  });

  it("runs the item for a new click at the same place", async () => {
    const { item, on_delete } = await open_menu("docs/a.md");
    item.dispatchEvent(pointer("pointerup", OPENED_AT, 2));

    item.dispatchEvent(pointer("pointerdown", OPENED_AT, 0, 1));
    item.dispatchEvent(pointer("pointerup", OPENED_AT, 0));
    item.click();

    expect(on_delete).toHaveBeenCalledTimes(1);
  });
});
