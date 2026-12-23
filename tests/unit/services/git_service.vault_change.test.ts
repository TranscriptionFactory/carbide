import { describe, expect, it, vi } from "vitest";
import { GitService, GitStore } from "$lib/features/git";
import type { GitPort, GitStatus } from "$lib/features/git";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { as_vault_id, as_vault_path } from "$lib/shared/types/ids";
import { create_test_git_adapter } from "../../adapters/test_git_adapter";
import { create_test_vault } from "../helpers/test_fixtures";

const vault_a = create_test_vault({
  id: as_vault_id("a"),
  path: as_vault_path("/vaults/a"),
});
const vault_b = create_test_vault({
  id: as_vault_id("b"),
  path: as_vault_path("/vaults/b"),
});

const status_a: GitStatus = {
  branch: "branch-a",
  is_dirty: true,
  ahead: 1,
  behind: 1,
  has_remote: true,
  has_upstream: true,
  remote_url: "git@example.com:a.git",
  pull_in_progress: "merge",
  files: [{ path: "notes/a.md", status: "conflicted" }],
};

const remote_ok = { success: true, message: null, error: null };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function create_harness(overrides: Partial<GitPort> = {}) {
  const port: GitPort = {
    ...create_test_git_adapter(),
    has_repo: vi.fn(() => Promise.resolve(true)),
    status: vi.fn(() => Promise.resolve(status_a)),
    ...overrides,
  };
  const vault_store = new VaultStore();
  vault_store.set_vault(vault_a);
  const git_store = new GitStore();
  const op_store = new OpStore();
  const service = new GitService(
    port,
    vault_store,
    git_store,
    op_store,
    () => 1000,
    vi.fn(),
  );
  const open_vault_b = () => {
    vault_store.set_vault(vault_b);
    git_store.reset();
  };
  return { service, port, vault_store, git_store, op_store, open_vault_b };
}

function snapshot(store: GitStore) {
  return {
    enabled: store.enabled,
    branch: store.branch,
    has_remote: store.has_remote,
    remote_url: store.remote_url,
    pull_in_progress: store.pull_in_progress,
    sync_status: store.sync_status,
    error: store.error,
    last_commit_time: store.last_commit_time,
    changed_files: [...store.changed_files],
    staged_paths: [...store.staged_paths],
    history: [...store.history],
    timeline: [...store.timeline],
  };
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("GitService after a change to a vault with no repository", () => {
  it.each([
    ["has no repository", () => Promise.resolve(false)],
    ["cannot be read", () => Promise.reject(new Error("no access"))],
  ])("check_repo leaves nothing of the old vault when it %s", async (_, b) => {
    const { service, vault_store, git_store } = create_harness({
      has_repo: (path) => (path === vault_a.path ? Promise.resolve(true) : b()),
      pull: () =>
        Promise.resolve({ success: false, message: null, error: "conflicts" }),
    });
    await service.check_repo();
    await service.pull();
    expect(git_store.conflict_count).toBe(1);
    expect(git_store.sync_status).toBe("error");

    vault_store.set_vault(vault_b);
    await service.check_repo();

    expect(snapshot(git_store)).toEqual(snapshot(new GitStore()));
  });
});

type Step = {
  name: string;
  method: keyof GitPort;
  value: unknown;
  run: (service: GitService) => Promise<unknown>;
};

const steps: Step[] = [
  {
    name: "check_repo",
    method: "has_repo",
    value: true,
    run: (s) => s.check_repo(),
  },
  {
    name: "refresh_status",
    method: "status",
    value: status_a,
    run: (s) => s.refresh_status(),
  },
  {
    name: "init_repo",
    method: "has_repo",
    value: true,
    run: (s) => s.init_repo(),
  },
  {
    name: "auto_commit",
    method: "auto_commit",
    value: "sha",
    run: (s) => s.auto_commit(["a.md"]),
  },
  {
    name: "commit_all",
    method: "stage_and_commit",
    value: "sha",
    run: (s) => s.commit_all(),
  },
  {
    name: "commit_staged",
    method: "stage_and_commit",
    value: "sha",
    run: (s) => s.commit_staged("message", ["a.md"]),
  },
  {
    name: "create_checkpoint",
    method: "stage_and_commit",
    value: "sha",
    run: (s) => s.create_checkpoint("before"),
  },
  {
    name: "load_history",
    method: "log",
    value: [{ hash: "a" }],
    run: (s) => s.load_history(null, 20),
  },
  {
    name: "load_timeline",
    method: "log",
    value: [{ hash: "a" }],
    run: (s) => s.load_timeline("a.md", 20),
  },
  {
    name: "restore_version",
    method: "restore_file",
    value: "sha",
    run: (s) => s.restore_version("a.md", "sha"),
  },
  {
    name: "discard_file",
    method: "discard_file",
    value: undefined,
    run: (s) => s.discard_file("a.md"),
  },
  {
    name: "discard_all",
    method: "discard_all",
    value: ["a.md"],
    run: (s) => s.discard_all(["a.md"]),
  },
  { name: "push", method: "push", value: remote_ok, run: (s) => s.push() },
  { name: "pull", method: "pull", value: remote_ok, run: (s) => s.pull() },
  {
    name: "resolve_conflict",
    method: "resolve_conflict",
    value: undefined,
    run: (s) => s.resolve_conflict("a.md", "mine"),
  },
  {
    name: "mark_resolved",
    method: "mark_resolved",
    value: undefined,
    run: (s) => s.mark_resolved("a.md"),
  },
  {
    name: "finish_pull",
    method: "finish_pull",
    value: undefined,
    run: (s) => s.finish_pull(),
  },
  {
    name: "cancel_pull",
    method: "cancel_pull",
    value: undefined,
    run: (s) => s.cancel_pull(),
  },
  {
    name: "fetch_remote",
    method: "fetch",
    value: remote_ok,
    run: (s) => s.fetch_remote(),
  },
  {
    name: "add_remote",
    method: "add_remote",
    value: remote_ok,
    run: (s) => s.add_remote("url"),
  },
  {
    name: "set_remote_url",
    method: "set_remote_url",
    value: remote_ok,
    run: (s) => s.set_remote_url("url"),
  },
  { name: "sync", method: "status", value: status_a, run: (s) => s.sync() },
];

const writes = steps.filter(
  ({ name }) =>
    ![
      "check_repo",
      "refresh_status",
      "init_repo",
      "load_history",
      "load_timeline",
      "add_remote",
      "set_remote_url",
    ].includes(name),
);

function start_then_change_vault(step: Step) {
  const pending = deferred<unknown>();
  const calls: string[] = [];
  const harness = create_harness({
    [step.method]: vi.fn((path: string) => {
      calls.push(path);
      return pending.promise;
    }),
  });
  harness.git_store.has_upstream = true;
  return { ...harness, pending, calls };
}

describe("GitService result that arrives after the vault changed", () => {
  it.each(steps)("$name that passes changes nothing", async (step) => {
    const { service, git_store, open_vault_b, pending, calls } =
      start_then_change_vault(step);
    const done = step.run(service);
    await vi.waitFor(() => {
      expect(calls).toEqual([vault_a.path]);
    });

    open_vault_b();
    git_store.stage_file("a.md");
    const before = snapshot(git_store);
    pending.resolve(step.value);
    await done;

    expect(snapshot(git_store)).toEqual(before);
    expect(calls).toEqual([vault_a.path]);
  });

  it.each(steps)("$name that fails changes nothing", async (step) => {
    const { service, git_store, open_vault_b, pending, calls } =
      start_then_change_vault(step);
    const done = step.run(service);
    await vi.waitFor(() => {
      expect(calls).toEqual([vault_a.path]);
    });

    open_vault_b();
    const before = snapshot(git_store);
    pending.reject(new Error("late failure"));
    await done;

    expect(snapshot(git_store)).toEqual(before);
  });

  it("is kept when the user is back in the vault that started it", async () => {
    const pending = deferred<typeof remote_ok>();
    const { service, vault_store, git_store, open_vault_b } = create_harness({
      pull: () => pending.promise,
    });
    const done = service.pull();
    await settle();

    open_vault_b();
    vault_store.set_vault(vault_a);
    git_store.reset();
    pending.resolve(remote_ok);
    await done;

    expect(git_store.branch).toBe("branch-a");
    expect(git_store.sync_status).toBe("idle");
  });
});

describe("GitService operation that waits while the vault changes", () => {
  it.each(writes)("$name runs in neither vault", async (step) => {
    const first = deferred<typeof remote_ok>();
    const method = vi.fn(() => Promise.resolve(step.value));
    const push_with_upstream = vi.fn(() => first.promise);
    const status = vi.fn(() => Promise.resolve(status_a));
    const { service, open_vault_b } = create_harness({
      status,
      push_with_upstream,
      [step.method]: method,
    });
    const blocker = service.push();
    await settle();
    const queued = step.run(service);

    open_vault_b();
    status.mockClear();
    first.resolve(remote_ok);
    await Promise.all([blocker, queued]);

    expect(method).not.toHaveBeenCalled();
    expect(push_with_upstream).toHaveBeenCalledTimes(1);
    expect(status).not.toHaveBeenCalled();
  });

  it("a board restore that did not run reports it", async () => {
    const first = deferred<typeof remote_ok>();
    const { service, open_vault_b } = create_harness({
      push_with_upstream: () => first.promise,
    });
    const blocker = service.push();
    await settle();
    const restore = service.restore_version("b.canvas", "sha", "{}");
    const outcome = expect(restore).rejects.toThrow("vault changed");

    open_vault_b();
    first.resolve(remote_ok);

    await blocker;
    await outcome;
  });
});

describe("GitService operation with more than one step", () => {
  it("sync stops after the pull and pushes in neither vault", async () => {
    const pending = deferred<typeof remote_ok>();
    const push = vi.fn(() => Promise.resolve(remote_ok));
    const { service, git_store, open_vault_b } = create_harness({
      stage_and_commit: () => Promise.resolve("sha"),
      pull: () => pending.promise,
      push,
      push_with_upstream: push,
    });
    const done = service.sync();
    await settle();

    open_vault_b();
    pending.resolve(remote_ok);

    expect((await done).success).toBe(false);
    expect(push).not.toHaveBeenCalled();
    expect(snapshot(git_store)).toEqual(snapshot(new GitStore()));
  });

  it("a commit stops when the vault changes during the repository check", async () => {
    const pending = deferred<boolean>();
    const stage_and_commit = vi.fn(() => Promise.resolve("sha"));
    const { service, open_vault_b } = create_harness({
      has_repo: () => pending.promise,
      stage_and_commit,
    });
    const done = service.commit_staged("message", ["a.md"]);
    await settle();

    open_vault_b();
    pending.resolve(true);

    expect((await done).status).toBe("failed");
    expect(stage_and_commit).not.toHaveBeenCalled();
  });

  it("init_repo makes no repository when the vault changes during the check", async () => {
    const pending = deferred<boolean>();
    const init_repo = vi.fn(() => Promise.resolve());
    const { service, open_vault_b } = create_harness({
      has_repo: () => pending.promise,
      init_repo,
    });
    const done = service.init_repo();
    await settle();

    open_vault_b();
    pending.resolve(false);

    expect((await done).status).toBe("failed");
    expect(init_repo).not.toHaveBeenCalled();
  });

  it("a checkpoint keeps its commit and tags neither vault", async () => {
    const pending = deferred<string>();
    const create_tag = vi.fn(() => Promise.resolve());
    const { service, open_vault_b } = create_harness({
      stage_and_commit: () => pending.promise,
      create_tag,
    });
    const done = service.create_checkpoint("before");
    await settle();

    open_vault_b();
    pending.resolve("sha");

    expect(await done).toMatchObject({ status: "created", sha: "sha" });
    expect(create_tag).not.toHaveBeenCalled();
  });
});

describe("GitService error", () => {
  it("goes away when a restore starts", async () => {
    const pending = deferred<string>();
    const { service, git_store } = create_harness({
      restore_file: () => pending.promise,
    });
    git_store.set_error("old");
    const done = service.restore_version("a.md", "sha");
    await settle();
    expect(git_store.error).toBeNull();
    pending.resolve("sha");
    await done;
  });
});
