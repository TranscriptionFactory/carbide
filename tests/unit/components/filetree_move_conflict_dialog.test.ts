/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import FiletreeMoveConflictDialog from "$lib/features/folder/ui/filetree_move_conflict_dialog.svelte";

let app: ReturnType<typeof mount> | null = null;

async function render() {
  const handlers = {
    on_replace: vi.fn(),
    on_keep_both: vi.fn(),
    on_skip: vi.fn(),
    on_cancel: vi.fn(),
  };
  app = mount(FiletreeMoveConflictDialog, {
    target: document.body,
    props: {
      open: true,
      target_folder: "Archive",
      conflicts: [
        {
          path: "Projects",
          new_path: "Archive/Projects",
          error: "target already exists",
        },
      ],
      ...handlers,
    },
  });
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
  return handlers;
}

function buttons(): HTMLButtonElement[] {
  return [
    ...document.querySelectorAll<HTMLButtonElement>("[data-confirm-button]"),
  ];
}

const labels = () => buttons().map((button) => button.textContent.trim());

// bits-ui releases its scroll lock on a timer that needs the document.
const SCROLL_LOCK_RELEASE_MS = 50;

afterEach(async () => {
  if (app) await unmount(app);
  app = null;
  await new Promise((resolve) => setTimeout(resolve, SCROLL_LOCK_RELEASE_MS));
  document.body.innerHTML = "";
});

describe("move conflict dialog", () => {
  it("names what Replace and Keep both do", async () => {
    await render();

    expect(labels()).toEqual([
      "Cancel",
      "Skip conflicts",
      "Keep both",
      "Replace",
    ]);
    const text = document.body.textContent.replace(/\s+/g, " ");
    expect(text).toContain("Replace moves the existing items to the trash.");
    expect(text).toContain(
      "Keep both adds a number to the names of the moved items.",
    );
  });

  it("focuses Cancel, so Enter does not replace", async () => {
    await render();

    expect(document.activeElement?.textContent.trim()).toBe("Cancel");
  });

  it.each([
    ["Replace", "on_replace"],
    ["Keep both", "on_keep_both"],
    ["Skip conflicts", "on_skip"],
  ] as const)("%s runs only its own handler", async (label, handler) => {
    const handlers = await render();

    buttons()
      .find((button) => button.textContent.trim() === label)
      ?.click();

    for (const [name, spy] of Object.entries(handlers)) {
      expect(spy).toHaveBeenCalledTimes(name === handler ? 1 : 0);
    }
  });
});
