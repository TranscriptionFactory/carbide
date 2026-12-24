/** @vitest-environment jsdom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MoveItemsDialog from "$lib/features/folder/ui/move_items_dialog.svelte";
import type { MoveItem } from "$lib/shared/types/filetree";
import { create_replaceable_props } from "../helpers/reactive_props.svelte";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";

const FOLDERS = ["docs", "docs/sub", "zoo", "@linked", "@linked/zotero"];
const note = (path: string): MoveItem => ({ path, is_folder: false });

// bits-ui releases its scroll lock on a timer that needs the document.
const SCROLL_LOCK_RELEASE_MS = 50;

let app: ReturnType<typeof mount> | null = null;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

afterEach(async () => {
  if (app) await unmount(app);
  app = null;
  await new Promise((resolve) => setTimeout(resolve, SCROLL_LOCK_RELEASE_MS));
  document.body.innerHTML = "";
});

function render(items: MoveItem[]) {
  const on_confirm = vi.fn();
  const state = create_replaceable_props<Record<string, unknown>>({
    open: true,
    items,
    target_folder: "",
    folder_paths: FOLDERS,
    on_update_target: (target_folder: string) => {
      state.replace({ target_folder });
    },
    on_confirm,
    on_cancel: vi.fn(),
  });
  app = mount(MoveItemsDialog as never, {
    target: document.body,
    props: state.props as never,
  });
  flushSync();
  const input = () => {
    const element = document.querySelector<HTMLInputElement>(
      ".FolderSuggest__input",
    );
    if (!element) throw new Error("the dialog has no folder field");
    return element;
  };
  return {
    on_confirm,
    move_button: () => {
      const button = [...document.querySelectorAll("button")].find(
        (entry) => entry.textContent?.trim() === "Move",
      );
      if (!button) throw new Error("the dialog has no Move button");
      return button;
    },
    type: (text: string) => {
      input().value = text;
      input().dispatchEvent(new InputEvent("input", { bubbles: true }));
      flushSync();
    },
    suggestions: () =>
      [...document.querySelectorAll(".FolderSuggest__item")].map((entry) =>
        entry.textContent?.trim(),
      ),
  };
}

describe("the move dialog", () => {
  it("can move at once after the user typed the full folder path", () => {
    const dialog = render([note("a.md"), note("b.md")]);
    expect(dialog.move_button().disabled).toBe(true);

    dialog.type("docs/sub/");
    dialog.move_button().click();

    expect(dialog.on_confirm).toHaveBeenCalledTimes(1);
    expect(document.body.textContent).toContain("Move 2 items");
  });

  it("cannot move to a part of a folder name", () => {
    const dialog = render([note("a.md")]);

    dialog.type("doc");

    expect(dialog.move_button().disabled).toBe(true);
    expect(document.body.textContent).toContain("This folder does not exist");
  });

  it("offers no linked source and no folder below a moved folder", () => {
    const dialog = render([{ path: "docs", is_folder: true }]);

    dialog.type("o");

    expect(dialog.suggestions()).toEqual(["zoo"]);
  });
});
