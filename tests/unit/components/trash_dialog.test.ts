/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { flushSync, mount, unmount } from "../helpers/svelte_client_runtime";
import TrashDialog from "$lib/features/note/ui/trash_dialog.svelte";
import type { TrashListEntry } from "$lib/features/note";

let app: ReturnType<typeof mount> | null = null;

function entry(
  trash_id: string,
  original_path: string,
  is_copy = false,
): TrashListEntry {
  const deleted_at_ms = Date.now() - 2 * 60 * 60 * 1000;
  return {
    trash_id,
    original_path,
    is_copy,
    is_dir: false,
    deleted_at_ms,
    expires_at_ms: deleted_at_ms + 7 * 24 * 60 * 60 * 1000,
  };
}

async function settle() {
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
}

async function render(props: Record<string, unknown> = {}) {
  const handlers = {
    on_restore: vi.fn(),
    on_request_delete: vi.fn(),
    on_confirm_delete: vi.fn(),
    on_cancel_delete: vi.fn(),
    on_close: vi.fn(),
  };
  app = mount(TrashDialog, {
    target: document.body,
    props: {
      open: true,
      entries: [
        entry("t1", "docs/alpha.md"),
        entry("c2", "notes/plan.md", true),
        entry("c1", "notes/plan.md", true),
      ],
      pending_delete: null,
      is_loading: false,
      is_restoring: false,
      is_deleting: false,
      error: null,
      ...handlers,
      ...props,
    },
  });
  await settle();
  return handlers;
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find((candidate) =>
    (candidate.getAttribute("aria-label") ?? candidate.textContent)
      .trim()
      .startsWith(label),
  );
  if (!found) throw new Error(`no button "${label}"`);
  return found;
}

const text = () => document.body.textContent.replace(/\s+/g, " ");

// bits-ui releases its scroll lock on a timer that needs the document.
const SCROLL_LOCK_RELEASE_MS = 50;

afterEach(async () => {
  if (app) await unmount(app);
  app = null;
  await new Promise((resolve) => setTimeout(resolve, SCROLL_LOCK_RELEASE_MS));
  document.body.innerHTML = "";
});

describe("Recently Deleted dialog", () => {
  it("shows the name, the folder, the age and the days left of a deleted note", async () => {
    const handlers = await render();

    const deleted = document.querySelector('[aria-label="Deleted items"]');
    expect(deleted?.textContent.replace(/\s+/g, " ")).toContain(
      "alpha docs · 2h ago · 7 days left",
    );
    expect(deleted?.textContent).not.toContain("plan");

    button("Restore: alpha").click();
    expect(handlers.on_restore.mock.calls).toEqual([["t1"]]);
    button("Delete for good: alpha").click();
    expect(handlers.on_request_delete.mock.calls).toEqual([[["t1"], "alpha"]]);
  });

  it("holds the copies of one note in one row that opens", async () => {
    const handlers = await render();
    expect(text()).toContain("notes · 2 versions");
    expect(
      document.querySelector('[aria-label="Versions of plan"]'),
    ).toBeNull();

    const toggle = document.querySelector<HTMLButtonElement>("[aria-expanded]");
    toggle?.click();
    await settle();

    expect(
      document.querySelectorAll('[aria-label="Versions of plan"] li'),
    ).toHaveLength(2);
    button("Restore as a new note").click();
    expect(handlers.on_restore.mock.calls).toEqual([["c2"]]);
    button("Delete all versions for good: plan").click();
    expect(handlers.on_request_delete.mock.calls).toEqual([
      [["c2", "c1"], "all earlier versions of plan"],
    ]);
  });

  it("asks before a delete, with the focus on Cancel", async () => {
    const handlers = await render({
      pending_delete: { trash_ids: ["t1"], label: "alpha" },
    });

    expect(text()).toContain("You cannot get alpha back after this.");
    expect(document.activeElement?.textContent.trim()).toBe("Cancel");
    button("Delete for good").click();
    expect(handlers.on_confirm_delete).toHaveBeenCalledTimes(1);
    expect(handlers.on_close).not.toHaveBeenCalled();
  });

  it("says that the trash is empty, or why the list is missing", async () => {
    await render({ entries: [] });
    expect(text()).toContain("The trash is empty");

    if (app) await unmount(app);
    await render({ entries: [], error: "cannot read trash" });
    expect(text()).toContain("cannot read trash");
    expect(text()).not.toContain("The trash is empty");
  });

  it("takes no second click while a restore runs", async () => {
    await render({ is_restoring: true });

    expect(button("Restore: alpha").disabled).toBe(true);
    expect(button("Delete for good: alpha").disabled).toBe(true);
  });
});
