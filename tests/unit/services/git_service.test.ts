import { describe, expect, it, vi } from "vitest";
import checkpoint_tags from "../../fixtures/checkpoint_tags.json";
import { GitService } from "$lib/features/git/application/git_service";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import type { GitPort } from "$lib/features/git/ports";
import { create_test_vault } from "../helpers/test_fixtures";

function create_mock_port() {
  const has_repo = vi.fn().mockResolvedValue(true);
  const init_repo = vi.fn().mockResolvedValue(undefined);
  const status = vi.fn().mockResolvedValue({
    branch: "main",
    is_dirty: false,
    ahead: 0,
    behind: 0,
    has_remote: false,
    has_upstream: false,
    remote_url: null,
    files: [],
  });
  const stage_and_commit = vi.fn().mockResolvedValue("abc123");
  const auto_commit = vi.fn().mockResolvedValue("abc123");
  const log = vi.fn().mockResolvedValue([]);
  const diff = vi
    .fn()
    .mockResolvedValue({ additions: 0, deletions: 0, hunks: [] });
  const diff_working = vi
    .fn()
    .mockResolvedValue({ additions: 0, deletions: 0, hunks: [] });
  const show_file_at_commit = vi.fn().mockResolvedValue("file content");
  const restore_file = vi.fn().mockResolvedValue("def456");
  const discard_file = vi.fn().mockResolvedValue(undefined);
  const discard_all = vi
    .fn()
    .mockImplementation((_vault: string, paths: string[]) =>
      Promise.resolve(paths),
    );
  const create_tag = vi.fn().mockResolvedValue(undefined);
  const push = vi
    .fn()
    .mockResolvedValue({ success: true, message: null, error: null });
  const fetch = vi
    .fn()
    .mockResolvedValue({ success: true, message: null, error: null });
  const pull = vi
    .fn()
    .mockResolvedValue({ success: true, message: null, error: null });
  const add_remote = vi
    .fn()
    .mockResolvedValue({ success: true, message: null, error: null });
  const set_remote_url = vi
    .fn()
    .mockResolvedValue({ success: true, message: null, error: null });
  const push_with_upstream = vi
    .fn()
    .mockResolvedValue({ success: true, message: null, error: null });

  const port: GitPort = {
    has_repo,
    init_repo,
    status,
    stage_and_commit,
    auto_commit,
    log,
    diff,
    diff_working,
    show_file_at_commit,
    restore_file,
    discard_file,
    discard_all,
    create_tag,
    push,
    fetch,
    pull,
    resolve_conflict: () => Promise.resolve(),
    mark_resolved: () => Promise.resolve(),
    finish_pull: () => Promise.resolve(),
    cancel_pull: () => Promise.resolve(),
    add_remote,
    set_remote_url,
    push_with_upstream,
  };

  return {
    port,
    has_repo,
    init_repo,
    status,
    stage_and_commit,
    auto_commit,
    log,
    diff,
    diff_working,
    show_file_at_commit,
    restore_file,
    discard_file,
    discard_all,
    create_tag,
    push,
    fetch,
    pull,
    add_remote,
    set_remote_url,
    push_with_upstream,
  };
}

function create_harness() {
  const mocks = create_mock_port();
  const vault_store = new VaultStore();
  const git_store = new GitStore();
  const op_store = new OpStore();
  const now_ms = vi.fn().mockReturnValue(1000);

  vault_store.set_vault(create_test_vault());

  const suppress_watcher = vi.fn();

  const service = new GitService(
    mocks.port,
    vault_store,
    git_store,
    op_store,
    now_ms,
    suppress_watcher,
  );
  return {
    service,
    ...mocks,
    vault_store,
    git_store,
    op_store,
    now_ms,
    suppress_watcher,
  };
}

describe("GitService", () => {
  it("check_repo sets enabled on store", async () => {
    const { service, git_store } = create_harness();
    await service.check_repo();
    expect(git_store.enabled).toBe(true);
  });

  it("check_repo sets disabled when no repo", async () => {
    const { service, has_repo, git_store } = create_harness();
    has_repo.mockResolvedValue(false);
    await service.check_repo();
    expect(git_store.enabled).toBe(false);
  });

  it("init_repo calls port and enables store", async () => {
    const { service, has_repo, init_repo, git_store, op_store } =
      create_harness();
    has_repo.mockResolvedValue(false);
    const result = await service.init_repo();
    expect(init_repo).toHaveBeenCalled();
    expect(git_store.enabled).toBe(true);
    expect(op_store.get("git.init").status).toBe("success");
    expect(result).toEqual({ status: "initialized" });
  });

  it("init_repo does not reinitialize existing repo", async () => {
    const { service, has_repo, init_repo, op_store } = create_harness();
    has_repo.mockResolvedValue(true);
    const result = await service.init_repo();
    expect(init_repo).not.toHaveBeenCalled();
    expect(op_store.get("git.init").status).toBe("success");
    expect(result).toEqual({ status: "already_repo" });
  });

  it("init_repo handles errors", async () => {
    const { service, has_repo, init_repo, git_store, op_store } =
      create_harness();
    has_repo.mockResolvedValue(false);
    init_repo.mockRejectedValue(new Error("init failed"));
    const result = await service.init_repo();
    expect(git_store.error).toBe("init failed");
    expect(op_store.get("git.init").status).toBe("error");
    expect(result).toEqual({ status: "failed", error: "init failed" });
  });

  it("refresh_status updates store", async () => {
    const { service, status, git_store } = create_harness();
    status.mockResolvedValue({
      branch: "dev",
      is_dirty: true,
      ahead: 1,
      behind: 0,
      files: [{ path: "a.md", status: "modified" }],
    });
    await service.refresh_status();
    expect(git_store.branch).toBe("dev");
    expect(git_store.is_dirty).toBe(true);
    expect(git_store.pending_files).toBe(1);
  });

  it("auto_commit single file uses note title in message", async () => {
    const { service, auto_commit, stage_and_commit, status, git_store } =
      create_harness();
    status.mockResolvedValue({
      branch: "main",
      is_dirty: true,
      ahead: 0,
      behind: 0,
      files: [{ path: "notes/my_note.md", status: "modified" }],
    });
    await service.auto_commit(["notes/my_note.md"]);
    // Autocommit must never reach the command that may stage a deletion.
    expect(stage_and_commit).not.toHaveBeenCalled();
    expect(auto_commit).toHaveBeenCalledWith(
      expect.anything(),
      "Update: my_note (1970-01-01T00:00:01.000Z)",
      ["notes/my_note.md"],
    );
    expect(git_store.sync_status).toBe("idle");
    expect(git_store.last_commit_time).toBe(1000);
    expect(status).toHaveBeenCalled();
  });

  it("auto_commit multiple files uses count in message", async () => {
    const { service, auto_commit, status } = create_harness();
    status.mockResolvedValue({
      branch: "main",
      is_dirty: true,
      ahead: 0,
      behind: 0,
      files: [{ path: "a.md", status: "modified" }],
    });
    await service.auto_commit(["a.md", "b.md"]);
    expect(auto_commit).toHaveBeenCalledWith(
      expect.anything(),
      "Update: a, b (1970-01-01T00:00:01.000Z)",
      ["a.md", "b.md"],
    );
  });

  it("auto_commit handles errors", async () => {
    const { service, auto_commit, status, git_store, op_store } =
      create_harness();
    status.mockResolvedValue({
      branch: "main",
      is_dirty: true,
      ahead: 0,
      behind: 0,
      files: [{ path: "a.md", status: "modified" }],
    });
    auto_commit.mockRejectedValue(new Error("commit failed"));
    await service.auto_commit(["a.md"]);
    expect(git_store.sync_status).toBe("error");
    expect(git_store.error).toBe("commit failed");
    expect(op_store.get("git.commit").status).toBe("error");
  });

  it("create_checkpoint commits with description", async () => {
    const { service, stage_and_commit, status, create_tag } = create_harness();
    status.mockResolvedValue({
      branch: "main",
      is_dirty: true,
      ahead: 0,
      behind: 0,
      files: [{ path: "a.md", status: "modified" }],
    });
    const result = await service.create_checkpoint("My checkpoint");
    expect(stage_and_commit).toHaveBeenCalledWith(
      expect.anything(),
      "Checkpoint: My checkpoint",
      null,
    );
    expect(create_tag).toHaveBeenCalledTimes(1);
    expect(create_tag).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining("checkpoint-my-checkpoint-"),
      "Checkpoint: My checkpoint",
    );
    // CC-1: the commit sha is the anchor an agent turn's end-of-turn diff
    // pins itself to; it used to be discarded one layer below this.
    expect(result).toEqual({ status: "created", sha: "abc123" });
  });

  it.each(checkpoint_tags)(
    "normalizes checkpoint tag: $description",
    async ({ description, slug }) => {
      const { service, status, create_tag } = create_harness();
      status.mockResolvedValue({
        branch: "main",
        is_dirty: true,
        ahead: 0,
        behind: 0,
        files: [{ path: "a.md", status: "modified" }],
      });
      await service.create_checkpoint(description);
      expect(create_tag).toHaveBeenCalledWith(
        expect.anything(),
        `checkpoint-${slug}-1000`,
        `Checkpoint: ${description}`,
      );
    },
  );

  it("create_checkpoint keeps the sha when only tagging fails", async () => {
    const { service, status, create_tag } = create_harness();
    status.mockResolvedValue({
      branch: "main",
      is_dirty: true,
      ahead: 0,
      behind: 0,
      files: [{ path: "a.md", status: "modified" }],
    });
    create_tag.mockRejectedValue(new Error("tag exists"));

    const result = await service.create_checkpoint("My checkpoint");

    // The commit landed; only the tag failed. Anchoring on the tag instead of
    // the sha would lose the anchor in exactly this case.
    expect(result).toEqual({
      status: "created",
      sha: "abc123",
      warning: "tag exists",
    });
  });

  it("create_checkpoint returns skipped when there is no diff", async () => {
    const { service, status, stage_and_commit, create_tag } = create_harness();
    stage_and_commit.mockRejectedValue(new Error("nothing to commit"));
    status.mockResolvedValue({
      branch: "main",
      is_dirty: false,
      ahead: 0,
      behind: 0,
      files: [],
    });

    const result = await service.create_checkpoint("No-op");
    expect(stage_and_commit).toHaveBeenCalled();
    expect(create_tag).not.toHaveBeenCalled();
    // Nothing was committed because the tree already matched HEAD, so HEAD
    // is the pre-checkpoint state and is still a usable anchor.
    expect(result).toEqual({ status: "skipped", sha: null });
  });

  it("create_checkpoint resolves HEAD as the anchor when it skips", async () => {
    const { service, status, stage_and_commit, log } = create_harness();
    stage_and_commit.mockRejectedValue(new Error("nothing to commit"));
    log.mockResolvedValue([{ hash: "head-sha" }]);
    status.mockResolvedValue({
      branch: "main",
      is_dirty: false,
      ahead: 0,
      behind: 0,
      files: [],
    });

    const result = await service.create_checkpoint("No-op");

    expect(log).toHaveBeenCalledWith(expect.anything(), null, 1);
    expect(result).toEqual({ status: "skipped", sha: "head-sha" });
  });

  it("create_checkpoint reports no anchor on an unborn branch", async () => {
    const { service, status, stage_and_commit, log } = create_harness();
    stage_and_commit.mockRejectedValue(new Error("nothing to commit"));
    log.mockResolvedValue([]);
    status.mockResolvedValue({
      branch: "main",
      is_dirty: false,
      ahead: 0,
      behind: 0,
      files: [],
    });

    const result = await service.create_checkpoint("No-op");

    expect(result).toEqual({ status: "skipped", sha: null });
  });

  it("get_working_diff forwards a base_ref to the port", async () => {
    const { service, diff_working } = create_harness();

    await service.get_working_diff("note.md", "anchor-sha");

    expect(diff_working).toHaveBeenCalledWith(
      expect.anything(),
      "note.md",
      "anchor-sha",
    );
  });

  it("get_working_diff leaves base_ref undefined when none is given", async () => {
    const { service, diff_working } = create_harness();

    await service.get_working_diff("note.md");

    expect(diff_working).toHaveBeenCalledWith(
      expect.anything(),
      "note.md",
      undefined,
    );
  });

  it("commit_all stages all changes with manual message", async () => {
    const { service, stage_and_commit, status } = create_harness();
    status.mockResolvedValue({
      branch: "main",
      is_dirty: true,
      ahead: 0,
      behind: 0,
      files: [{ path: "a.md", status: "modified" }],
    });
    await service.commit_all();
    expect(stage_and_commit).toHaveBeenCalledWith(
      expect.anything(),
      "Update: manual (1970-01-01T00:00:01.000Z)",
      null,
    );
  });

  it("skips commit when there is nothing to commit", async () => {
    const { service, auto_commit, status, op_store } = create_harness();
    auto_commit.mockRejectedValue(new Error("nothing to commit"));
    status.mockResolvedValue({
      branch: "main",
      is_dirty: false,
      ahead: 0,
      behind: 0,
      files: [],
    });
    await service.auto_commit(["a.md"]);
    expect(auto_commit).toHaveBeenCalled();
    expect(op_store.get("git.commit").status).toBe("success");
  });

  it("load_history populates store", async () => {
    const { service, log, git_store } = create_harness();
    const commits = [
      {
        hash: "abc",
        short_hash: "ab",
        author: "test",
        timestamp_ms: 100,
        message: "msg",
      },
    ];
    log.mockResolvedValue(commits);
    await service.load_history("notes/test.md", 20);
    expect(git_store.history).toEqual(commits);
    expect(git_store.history_note_path).toBe("notes/test.md");
    expect(git_store.history_limit).toBe(20);
    expect(git_store.has_more_history).toBe(false);
    expect(git_store.is_loading_history).toBe(false);
  });

  it("keeps board history when a request for the previous file finishes last", async () => {
    const { service, log, git_store } = create_harness();
    const pending = Promise.withResolvers<never[]>();
    log.mockReturnValueOnce(pending.promise).mockResolvedValueOnce([]);
    const old = service.load_history("note.md", 20);
    await service.load_history("board.canvas", 20);
    pending.resolve([]);
    await old;
    expect(git_store.history_note_path).toBe("board.canvas");
  });

  it("load_history reuses cached history for the same note", async () => {
    const { service, log, git_store } = create_harness();
    const commits = [
      {
        hash: "abc",
        short_hash: "ab",
        author: "test",
        timestamp_ms: 100,
        message: "msg",
      },
    ];
    log.mockResolvedValue(commits);

    await service.load_history("notes/test.md", 20);
    git_store.clear_history();
    await service.load_history("notes/test.md", 20);

    expect(log).toHaveBeenCalledTimes(1);
    expect(git_store.history).toEqual(commits);
  });

  it("load_more_history requests the next page and preserves selection", async () => {
    const { service, log, git_store } = create_harness();
    const initial_commits = Array.from({ length: 20 }, (_, index) => ({
      hash: `hash-${String(index)}`,
      short_hash: `h${String(index)}`,
      author: "test",
      timestamp_ms: index,
      message: `commit ${String(index)}`,
    }));
    const expanded_commits = Array.from({ length: 40 }, (_, index) => ({
      hash: `hash-${String(index)}`,
      short_hash: `h${String(index)}`,
      author: "test",
      timestamp_ms: index,
      message: `commit ${String(index)}`,
    }));
    const selected_commit = initial_commits[0];
    if (!selected_commit) {
      throw new Error("expected seeded commits");
    }
    log
      .mockResolvedValueOnce(initial_commits)
      .mockResolvedValueOnce(expanded_commits);

    await service.load_history("notes/test.md", 20);
    git_store.set_selected_commit(
      selected_commit,
      { additions: 1, deletions: 0, hunks: [] },
      null,
    );

    await service.load_more_history("notes/test.md", 20);

    expect(log).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      "notes/test.md",
      40,
    );
    expect(git_store.history).toEqual(expanded_commits);
    expect(git_store.history_limit).toBe(40);
    expect(git_store.has_more_history).toBe(true);
    expect(git_store.selected_commit?.hash).toBe("hash-0");
    expect(git_store.selected_diff).toEqual({
      additions: 1,
      deletions: 0,
      hunks: [],
    });
  });

  it("commit_all invalidates cached history after a successful commit", async () => {
    const { service, status, log, git_store } = create_harness();
    const commits = [
      {
        hash: "abc",
        short_hash: "ab",
        author: "test",
        timestamp_ms: 100,
        message: "msg",
      },
    ];
    log.mockResolvedValue(commits);
    status.mockResolvedValue({
      branch: "main",
      is_dirty: true,
      ahead: 0,
      behind: 0,
      has_remote: false,
      has_upstream: false,
      remote_url: null,
      files: [{ path: "a.md", status: "modified" }],
    });

    await service.load_history("notes/test.md", 20);
    expect(git_store.history).toHaveLength(1);

    await service.commit_all();

    expect(git_store.history).toEqual([]);
    git_store.clear_history();
    log.mockClear();

    await service.load_history("notes/test.md", 20);

    expect(log).toHaveBeenCalledTimes(1);
  });

  it("get_diff delegates to port", async () => {
    const { service, diff } = create_harness();
    await service.get_diff("aaa", "bbb", "file.md");
    expect(diff).toHaveBeenCalledWith(
      expect.anything(),
      "aaa",
      "bbb",
      "file.md",
    );
  });

  it("get_file_at_commit delegates to port", async () => {
    const { service, show_file_at_commit } = create_harness();
    const result = await service.get_file_at_commit("file.md", "abc");
    expect(result).toBe("file content");
    expect(show_file_at_commit).toHaveBeenCalledWith(
      expect.anything(),
      "file.md",
      "abc",
    );
  });

  it("restore_version calls port and refreshes status", async () => {
    const { service, restore_file, status, op_store, git_store } =
      create_harness();
    await service.restore_version("file.md", "abc123");
    expect(restore_file).toHaveBeenCalledWith(
      expect.anything(),
      "file.md",
      "abc123",
      undefined,
    );
    expect(op_store.get("git.restore").status).toBe("success");
    expect(git_store.sync_status).toBe("idle");
    expect(git_store.last_commit_time).toBe(1000);
    expect(status).toHaveBeenCalled();
  });

  it("pull invalidates cached history and refreshes status", async () => {
    const { service, pull, status, log, git_store } = create_harness();
    log.mockResolvedValue([
      {
        hash: "abc",
        short_hash: "ab",
        author: "test",
        timestamp_ms: 100,
        message: "msg",
      },
    ]);

    await service.load_history("notes/test.md", 20);
    await service.pull("rebase");

    expect(pull).toHaveBeenCalledWith(expect.anything(), "rebase");
    expect(git_store.history).toEqual([]);
    expect(status).toHaveBeenCalled();
  });

  it("fetch_remote refreshes status without invalidating cached history", async () => {
    const { service, fetch, status, log, git_store } = create_harness();
    const commits = [
      {
        hash: "abc",
        short_hash: "ab",
        author: "test",
        timestamp_ms: 100,
        message: "msg",
      },
    ];
    log.mockResolvedValue(commits);

    await service.load_history("notes/test.md", 20);
    await service.fetch_remote();

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(git_store.history).toEqual(commits);
    expect(status).toHaveBeenCalled();
  });

  it("add_remote refreshes status on success", async () => {
    const { service, add_remote, status } = create_harness();

    await service.add_remote("git@github.com:carbide/repo.git");

    expect(add_remote).toHaveBeenCalledWith(
      expect.anything(),
      "git@github.com:carbide/repo.git",
    );
    expect(status).toHaveBeenCalled();
  });

  it("set_remote_url updates the active origin and refreshes status", async () => {
    const { service, set_remote_url, status } = create_harness();

    await service.set_remote_url("git@github.com:carbide/repo.git");

    expect(set_remote_url).toHaveBeenCalledWith(
      expect.anything(),
      "git@github.com:carbide/repo.git",
    );
    expect(status).toHaveBeenCalled();
  });

  it("restore_version treats nothing-to-commit as success", async () => {
    const { service, restore_file, op_store, git_store } = create_harness();
    restore_file.mockRejectedValue(new Error("nothing to commit"));

    await service.restore_version("file.md", "abc123");

    expect(op_store.get("git.restore").status).toBe("success");
    expect(git_store.sync_status).toBe("idle");
    expect(git_store.error).toBeNull();
  });

  it("disables git when no vault is open", async () => {
    const { service, vault_store, git_store } = create_harness();
    vault_store.clear();
    await service.check_repo();
    expect(git_store.enabled).toBe(false);
  });

  it("load_history resets is_loading_history when port throws", async () => {
    const { service, log, git_store } = create_harness();
    log.mockRejectedValue(new Error("git log timed out after 10 seconds"));
    await service.load_history("notes/test.md", 20);
    expect(git_store.is_loading_history).toBe(false);
    expect(git_store.error).toBe("git log timed out after 10 seconds");
  });

  it("load_history propagates error message to git_store on port rejection", async () => {
    const { service, log, git_store, op_store } = create_harness();
    log.mockRejectedValue(new Error("connection refused"));
    await service.load_history("notes/test.md", 20);
    expect(git_store.error).toBe("connection refused");
    expect(op_store.get("git.history").status).toBe("error");
  });

  it("discard_file suppresses the watcher before writing and refreshes status", async () => {
    const {
      service,
      discard_file,
      status,
      op_store,
      git_store,
      suppress_watcher,
    } = create_harness();

    const result = await service.discard_file("notes/test.md");

    expect(suppress_watcher).toHaveBeenCalledWith("notes/test.md");
    expect(discard_file).toHaveBeenCalledWith(
      expect.anything(),
      "notes/test.md",
    );
    expect(result).toEqual({ status: "discarded", paths: ["notes/test.md"] });
    expect(op_store.get("git.discard").status).toBe("success");
    expect(git_store.sync_status).toBe("idle");
    expect(status).toHaveBeenCalled();
  });

  it("discard_file records no commit time", async () => {
    const { service, git_store } = create_harness();

    await service.discard_file("notes/test.md");

    expect(git_store.last_commit_time).toBeNull();
  });

  it("discard keeps cached history because nothing was committed", async () => {
    const { service, log, git_store } = create_harness();
    const commits = [
      {
        hash: "abc",
        short_hash: "ab",
        author: "test",
        timestamp_ms: 100,
        message: "msg",
      },
    ];
    log.mockResolvedValue(commits);

    await service.load_history("notes/test.md", 20);
    await service.discard_file("notes/test.md");

    expect(git_store.history).toEqual(commits);
  });

  it("discard_file surfaces a conflicted-file refusal as a failure", async () => {
    const { service, discard_file, git_store, op_store } = create_harness();
    discard_file.mockRejectedValue(
      new Error("notes/test.md has unresolved merge conflicts."),
    );

    const result = await service.discard_file("notes/test.md");

    expect(result).toEqual({
      status: "failed",
      error: "notes/test.md has unresolved merge conflicts.",
    });
    expect(op_store.get("git.discard").status).toBe("error");
    expect(git_store.sync_status).toBe("error");
  });

  it("discard_all suppresses every path and unstages what it discarded", async () => {
    const { service, discard_all, status, git_store, suppress_watcher } =
      create_harness();
    const files = [
      { path: "a.md", status: "modified" as const },
      { path: "b.md", status: "modified" as const },
    ];
    status.mockResolvedValue({
      branch: "main",
      is_dirty: true,
      ahead: 0,
      behind: 0,
      has_remote: false,
      has_upstream: false,
      remote_url: null,
      files,
    });
    git_store.set_status("main", true, 2, false, false, null, 0, 0, files);
    git_store.stage_all();

    const result = await service.discard_all(["a.md", "b.md"]);

    expect(suppress_watcher).toHaveBeenCalledWith("a.md");
    expect(suppress_watcher).toHaveBeenCalledWith("b.md");
    expect(discard_all).toHaveBeenCalledWith(expect.anything(), [
      "a.md",
      "b.md",
    ]);
    expect(result).toEqual({ status: "discarded", paths: ["a.md", "b.md"] });
    expect(git_store.staged_paths.size).toBe(0);
  });

  it("discard_all short-circuits on an empty selection", async () => {
    const { service, discard_all, op_store } = create_harness();

    const result = await service.discard_all([]);

    expect(result).toEqual({ status: "discarded", paths: [] });
    expect(discard_all).not.toHaveBeenCalled();
    expect(op_store.get("git.discard").status).toBe("idle");
  });
});
