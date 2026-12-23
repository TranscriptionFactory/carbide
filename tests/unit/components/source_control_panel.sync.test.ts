/**
 * @vitest-environment jsdom
 */
import { flushSync } from "svelte";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import type { AppContext } from "$lib/app/di/create_app_context";
import SourceControlPanel from "$lib/features/git/ui/source_control_panel.svelte";
import { as_vault_id, as_vault_path } from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";
import { render_with_app_context } from "../helpers/render_with_app_context";

let cleanup = () => {};

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

function render() {
  const stores = create_app_stores();
  stores.vault.set_vault(create_test_vault());
  stores.git.set_enabled(true);
  stores.git.set_status("main", false, 0, true, true, "url", 1, 1, []);
  const execute = vi.fn(() => Promise.resolve());
  const view = render_with_app_context(SourceControlPanel, {
    app_context: {
      stores,
      action_registry: { execute },
    } as unknown as Partial<AppContext>,
  });
  cleanup = () => {
    view.cleanup();
  };
  return { execute, stores, target: view.target };
}

function button(root: ParentNode, label: string) {
  return Array.from(root.querySelectorAll("button")).find(
    (el) =>
      el.getAttribute("aria-label") === label ||
      el.textContent.trim() === label,
  );
}

const sync_buttons = [
  ["Pull", ACTION_IDS.git_pull],
  ["Push", ACTION_IDS.git_push],
] as const;

describe("source control panel pull and push", () => {
  it.each(sync_buttons)("%s starts again after a failure", (label, action) => {
    const { stores, target, execute } = render();
    stores.git.set_sync_status("error");
    stores.git.set_error("could not reach the remote");
    flushSync();

    expect(button(target, label)?.disabled).toBe(false);
    button(target, label)?.click();

    expect(execute).toHaveBeenCalledWith(action);
  });

  it.each(sync_buttons)("%s is off while git runs", (label) => {
    const { stores, target } = render();
    stores.git.set_sync_status("pulling");
    flushSync();
    expect(button(target, label)?.disabled).toBe(true);
  });

  it.each(sync_buttons)("%s is off while a pull is not finished", (label) => {
    const { stores, target } = render();
    stores.git.set_sync_status("error");
    stores.git.set_pull_in_progress("merge");
    flushSync();
    expect(button(target, label)?.disabled).toBe(true);
  });
});

describe("source control panel error line", () => {
  const alert = (target: HTMLElement) =>
    target.querySelector('[role="alert"]')?.textContent.trim();

  it("shows the last error until the next operation starts", () => {
    const { stores, target } = render();
    expect(alert(target)).toBeUndefined();

    stores.git.set_sync_status("error");
    stores.git.set_error("could not reach the remote");
    flushSync();
    expect(alert(target)).toBe("could not reach the remote");

    stores.git.set_sync_status("pulling");
    stores.git.set_error(null);
    flushSync();
    expect(alert(target)).toBeUndefined();
  });

  it("does not show an error that no git operation caused", () => {
    const { stores, target } = render();
    stores.git.set_error("git log timed out");
    flushSync();
    expect(alert(target)).toBeUndefined();
  });
});

describe("source control panel after a vault change", () => {
  function open_other_vault(stores: ReturnType<typeof render>["stores"]) {
    stores.vault.set_vault(
      create_test_vault({
        id: as_vault_id("other"),
        path: as_vault_path("/other"),
      }),
    );
    stores.git.reset();
    flushSync();
  }

  it("shows no conflict and no action of the old vault", () => {
    const { stores, target } = render();
    stores.git.changed_files = [{ path: "a.md", status: "conflicted" }];
    stores.git.set_pull_in_progress("merge");
    flushSync();
    expect(button(target, "Keep mine")).toBeDefined();

    open_other_vault(stores);

    for (const label of ["Keep mine", "Cancel this pull", "Pull", "Push"])
      expect(button(target, label)).toBeUndefined();
  });

  it("loads the checkpoints of the new vault when the user opens them", () => {
    const { stores, target, execute } = render();
    const toggle = () => button(target, "Checkpoints");
    const loads = () =>
      execute.mock.calls.filter(
        ([id]: unknown[]) => id === ACTION_IDS.git_open_history,
      ).length;
    toggle()?.click();
    flushSync();
    expect(loads()).toBe(1);

    open_other_vault(stores);
    toggle()?.click();
    flushSync();

    expect(loads()).toBe(2);
  });
});
