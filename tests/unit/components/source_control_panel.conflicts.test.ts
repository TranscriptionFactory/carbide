/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../helpers/mock_app_context"),
);

import { ACTION_IDS } from "$lib/app";
import { create_app_stores } from "$lib/app/bootstrap/create_app_stores";
import type { AppContext } from "$lib/app/di/create_app_context";
import SourceControlPanel from "$lib/features/git/ui/source_control_panel.svelte";
import type { GitFileStatus, GitPullKind } from "$lib/features/git/types/git";
import { render_with_app_context } from "../helpers/render_with_app_context";

let cleanup = () => {};

afterEach(() => {
  cleanup();
  document.body.innerHTML = "";
});

function render(pull: GitPullKind | null, files: GitFileStatus[]) {
  const stores = create_app_stores();
  stores.git.changed_files = files;
  stores.git.set_pull_in_progress(pull);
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
  return { execute, target: view.target };
}

function button(root: ParentNode, label: string) {
  return Array.from(root.querySelectorAll("button")).find(
    (el) => el.textContent.trim() === label,
  );
}

const conflicts: GitFileStatus[] = [
  { path: "notes/a.md", status: "conflicted" },
  { path: "b.md", status: "conflicted" },
];
const incoming: GitFileStatus = { path: "incoming.md", status: "added" };

describe("source control panel during a pull that conflicts", () => {
  it("lists each conflicted file with its actions", () => {
    const { target, execute } = render("rebase", [...conflicts, incoming]);

    const cards = Array.from(target.querySelectorAll(".ConflictCard"));
    expect(cards.map((card) => card.getAttribute("aria-label"))).toEqual([
      "Conflict in notes/a.md",
      "Conflict in b.md",
    ]);
    const card = cards[0] as HTMLElement;
    for (const label of ["Keep mine", "Keep theirs", "Open", "Mark resolved"])
      button(card, label)?.click();

    const file_path = "notes/a.md";
    expect(execute.mock.calls.slice(1)).toEqual([
      [ACTION_IDS.git_resolve_conflict, { file_path, version: "mine" }],
      [ACTION_IDS.git_resolve_conflict, { file_path, version: "theirs" }],
      [ACTION_IDS.git_open_conflict, { file_path }],
      [ACTION_IDS.git_mark_resolved, { file_path }],
    ]);
  });

  it("offers no commit, stage or discard and no early finish", () => {
    const { target } = render("merge", [...conflicts, incoming]);

    expect(target.textContent).toContain("2 files changed both here and on");
    expect(target.querySelector(".CommitComposer")).toBeNull();
    expect(target.querySelector(".ChangeCard__toggle")).toBeNull();
    expect(button(target, "Discard All")).toBeUndefined();
    expect(button(target, "Finish pull")?.disabled).toBe(true);
  });

  it("finishes when no conflict is left", () => {
    const { target, execute } = render("merge", [incoming]);

    expect(target.textContent).toContain("All conflicts are resolved");
    button(target, "Finish pull")?.click();

    expect(execute).toHaveBeenCalledWith(ACTION_IDS.git_finish_pull);
  });

  it("asks before it cancels the pull", async () => {
    const { target, execute } = render("merge", conflicts);

    button(target, "Cancel this pull")?.click();
    expect(execute).not.toHaveBeenCalledWith(ACTION_IDS.git_cancel_pull);
    await vi.waitFor(() => {
      expect(document.body.textContent).toMatch(/Your commits\s+stay/);
    });
    button(document.body, "Cancel pull")?.click();

    expect(execute).toHaveBeenCalledWith(ACTION_IDS.git_cancel_pull);
  });

  it("offers no version for a conflict that no pull made", () => {
    const { target } = render(null, conflicts);

    expect(button(target, "Keep mine")).toBeUndefined();
    expect(button(target, "Finish pull")).toBeUndefined();
    expect(button(target, "Mark resolved")).toBeDefined();
  });

  it("keeps the usual controls when nothing conflicts", () => {
    const { target } = render(null, [incoming]);

    expect(target.querySelector(".SourceControlPanel__notice")).toBeNull();
    expect(target.querySelector(".CommitComposer")).not.toBeNull();
    expect(target.querySelector(".ChangeCard__toggle")).not.toBeNull();
    expect(button(target, "Discard All")).toBeDefined();
  });
});
