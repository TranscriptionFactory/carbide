/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  flushSync,
  mount,
  unmount,
} from "../../../helpers/svelte_client_runtime";
import VersionHistoryDialog from "$lib/features/git/ui/version_history_dialog.svelte";
import type { GitCommit } from "$lib/features/git/types/git";

const COMMIT: GitCommit = {
  hash: "0123456789abcdef",
  short_hash: "0123456",
  author: "A. Writer",
  timestamp_ms: 1_700_000_000_000,
  message: "Checkpoint: before rewrite",
};

type Mounted = { app: ReturnType<typeof mount>; target: HTMLElement };
let mounted: Mounted[] = [];

async function settle() {
  flushSync();
  await new Promise((resolve) => setTimeout(resolve, 20));
  flushSync();
}

async function render() {
  const on_restore = vi.fn();
  const on_close = vi.fn();
  const target = document.createElement("div");
  document.body.appendChild(target);
  const app = mount(VersionHistoryDialog, {
    target,
    props: {
      open: true,
      note_path: "notes/plan.md",
      commits: [COMMIT],
      is_loading: false,
      has_more: false,
      is_loading_more: false,
      is_restoring: false,
      selected_commit: COMMIT,
      diff: null,
      file_content: "old content",
      on_close,
      on_select_commit: vi.fn(),
      on_load_more: vi.fn(),
      on_restore,
    },
  });
  mounted.push({ app, target });
  await settle();
  return { on_restore, on_close };
}

function button(label: string): HTMLButtonElement {
  const found = [...document.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!found) throw new Error(`no button labelled ${label}`);
  return found;
}

function confirm_dialog(): HTMLElement | null {
  return document.querySelector('[role="alertdialog"]');
}

afterEach(() => {
  for (const { app, target } of mounted) {
    void unmount(app);
    target.remove();
  }
  mounted = [];
  document.body.innerHTML = "";
});

describe("version history restore", () => {
  it("does not restore when Restore This Version is clicked", async () => {
    const { on_restore } = await render();
    button("Restore This Version").click();
    await settle();
    expect(on_restore).not.toHaveBeenCalled();
  });

  it("asks first, naming the commit, the note and the replacement", async () => {
    await render();
    expect(confirm_dialog()).toBeNull();
    button("Restore This Version").click();
    await settle();
    const text = confirm_dialog()?.textContent ?? "";
    expect(text).toContain("0123456");
    expect(text).toContain("Checkpoint: before rewrite");
    expect(text).toContain("notes/plan.md");
    expect(text).toContain("is replaced");
  });

  it("focuses Cancel in the confirmation", async () => {
    await render();
    button("Restore This Version").click();
    await settle();
    expect(document.activeElement).toBe(button("Cancel"));
  });

  it("restores the chosen commit only after confirming", async () => {
    const { on_restore } = await render();
    button("Restore This Version").click();
    await settle();
    button("Restore").click();
    expect(on_restore).toHaveBeenCalledTimes(1);
    expect(on_restore).toHaveBeenCalledWith(COMMIT);
  });

  it("Cancel returns to the history without restoring or closing it", async () => {
    const { on_restore, on_close } = await render();
    button("Restore This Version").click();
    await settle();
    button("Cancel").click();
    await settle();
    expect(confirm_dialog()).toBeNull();
    expect(on_restore).not.toHaveBeenCalled();
    expect(on_close).not.toHaveBeenCalled();
  });

  it("Escape closes only the confirmation", async () => {
    const { on_restore, on_close } = await render();
    button("Restore This Version").click();
    await settle();
    document.activeElement?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Escape",
        bubbles: true,
        cancelable: true,
      }),
    );
    await settle();
    expect(confirm_dialog()).toBeNull();
    expect(on_restore).not.toHaveBeenCalled();
    expect(on_close).not.toHaveBeenCalled();
  });
});
