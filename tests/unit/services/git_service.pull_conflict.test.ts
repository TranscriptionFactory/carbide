import { describe, expect, it, vi } from "vitest";
import { GitService, GitStore } from "$lib/features/git";
import type { GitPort, GitStatus } from "$lib/features/git";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { create_test_git_adapter } from "../../adapters/test_git_adapter";
import { create_test_vault } from "../helpers/test_fixtures";

const CONFLICT_ERROR = "The pull has conflicts.";

const clean_status: GitStatus = {
  branch: "main",
  is_dirty: false,
  ahead: 1,
  behind: 1,
  has_remote: true,
  has_upstream: true,
  remote_url: "git@example.com:vault.git",
  pull_in_progress: null,
  files: [],
};

const conflicted_status: GitStatus = {
  ...clean_status,
  is_dirty: true,
  pull_in_progress: "merge",
  files: [
    { path: "notes/a.md", status: "conflicted" },
    { path: "notes/incoming.md", status: "added" },
  ],
};

function create_harness(overrides: Partial<GitPort> = {}) {
  let status = clean_status;
  const port: GitPort = {
    ...create_test_git_adapter(),
    has_repo: () => Promise.resolve(true),
    status: vi.fn(() => Promise.resolve(status)),
    pull: vi.fn(() => {
      status = conflicted_status;
      return Promise.resolve({
        success: false,
        message: null,
        error: CONFLICT_ERROR,
      });
    }),
    ...overrides,
  };
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const git_store = new GitStore();
  const suppress_watcher = vi.fn();
  const service = new GitService(
    port,
    vault_store,
    git_store,
    new OpStore(),
    () => 1000,
    suppress_watcher,
  );
  return {
    service,
    port,
    git_store,
    suppress_watcher,
    set_status: (next: GitStatus) => {
      status = next;
    },
  };
}

describe("GitService with a pull that conflicts", () => {
  it.each(["pull", "sync"] as const)(
    "%s lists the conflicted files after it fails",
    async (method) => {
      const { service, git_store } = create_harness();

      const result = await service[method]();

      expect(result.success).toBe(false);
      expect(git_store.conflict_count).toBe(1);
      expect(git_store.error).toBe(CONFLICT_ERROR);
    },
  );

  it("sync stops with the cause and pushes nothing while a pull is not finished", async () => {
    const cause = "Finish or cancel the pull first";
    const push = vi.fn();
    const { service, git_store, set_status } = create_harness({
      stage_and_commit: () => Promise.reject(new Error(cause)),
      pull: () =>
        Promise.resolve({ success: false, message: null, error: cause }),
      push,
    });
    set_status(conflicted_status);

    const result = await service.sync();

    expect(result.error).toBe(cause);
    expect(push).not.toHaveBeenCalled();
    expect(git_store.pull_in_progress).toBe("merge");
  });

  it("autocommit that is refused shows the conflicts and the cause", async () => {
    const { service, git_store, set_status } = create_harness({
      auto_commit: () => Promise.reject(new Error("Finish the pull first")),
    });
    set_status(conflicted_status);

    await service.auto_commit(["notes/a.md"]);

    expect(git_store.error).toBe("Finish the pull first");
    expect(git_store.conflict_count).toBe(1);
  });

  it("a checkpoint that is refused reports the cause and makes no tag", async () => {
    const create_tag = vi.fn();
    const { service } = create_harness({
      stage_and_commit: () =>
        Promise.reject(new Error("Finish or cancel the pull first")),
      create_tag,
    });

    const result = await service.create_checkpoint("before agent turn");

    expect(result).toEqual({
      status: "failed",
      error: "Finish or cancel the pull first",
    });
    expect(create_tag).not.toHaveBeenCalled();
  });

  it("resolve_conflict writes the version and refreshes the list", async () => {
    const resolve_conflict = vi.fn(() => {
      set_status({ ...conflicted_status, files: [] });
      return Promise.resolve();
    });
    const { service, git_store, suppress_watcher, set_status } = create_harness(
      { resolve_conflict },
    );
    await service.pull();

    const result = await service.resolve_conflict("notes/a.md", "theirs");

    expect(result).toEqual({ status: "done" });
    expect(resolve_conflict).toHaveBeenCalledWith(
      create_test_vault().path,
      "notes/a.md",
      "theirs",
    );
    expect(suppress_watcher).toHaveBeenCalledWith("notes/a.md");
    expect(git_store.conflict_count).toBe(0);
    expect(git_store.pull_in_progress).toBe("merge");
  });

  it.each(["finish_pull", "cancel_pull"] as const)(
    "%s ends the pull and clears the error",
    async (method) => {
      const { service, git_store, set_status } = create_harness({
        [method]: vi.fn(() => {
          set_status(clean_status);
          return Promise.resolve();
        }),
      });
      await service.pull();

      expect(await service[method]()).toEqual({ status: "done" });

      expect(git_store.pull_in_progress).toBeNull();
      expect(git_store.sync_status).toBe("idle");
      expect(git_store.error).toBeNull();
    },
  );

  it("finish_pull that stops at a new conflict lists it", async () => {
    const { service, git_store, set_status } = create_harness({
      finish_pull: () => {
        set_status(conflicted_status);
        return Promise.reject(new Error(CONFLICT_ERROR));
      },
    });

    expect(await service.finish_pull()).toEqual({
      status: "failed",
      error: CONFLICT_ERROR,
    });
    expect(git_store.conflict_count).toBe(1);
  });

  it("a vault switch forgets the pull that is not finished", async () => {
    const { service, git_store } = create_harness();
    await service.pull();

    git_store.reset();

    expect(git_store.pull_in_progress).toBeNull();
    expect(git_store.conflict_count).toBe(0);
  });
});
