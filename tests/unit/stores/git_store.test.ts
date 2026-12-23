import { describe, expect, it } from "vitest";
import { GitStore } from "$lib/features/git/state/git_store.svelte";

describe("GitStore", () => {
  it("starts disabled with default values", () => {
    const store = new GitStore();
    expect(store.enabled).toBe(false);
    expect(store.branch).toBe("main");
    expect(store.is_dirty).toBe(false);
    expect(store.pending_files).toBe(0);
    expect(store.sync_status).toBe("idle");
    expect(store.last_commit_time).toBeNull();
    expect(store.error).toBeNull();
    expect(store.history).toEqual([]);
    expect(store.history_note_path).toBeNull();
    expect(store.history_limit).toBe(0);
    expect(store.has_more_history).toBe(false);
    expect(store.is_loading_history).toBe(false);
    expect(store.is_loading_more_history).toBe(false);
    expect(store.selected_commit).toBeNull();
    expect(store.selected_diff).toBeNull();
    expect(store.selected_file_content).toBeNull();
    expect(store.is_loading_diff).toBe(false);
  });

  it("sets enabled state", () => {
    const store = new GitStore();
    store.set_enabled(true);
    expect(store.enabled).toBe(true);
  });

  it("sets status fields", () => {
    const store = new GitStore();
    store.set_status(
      "feature/test",
      true,
      3,
      true,
      true,
      "git@github.com:user/repo.git",
      2,
      1,
    );
    expect(store.branch).toBe("feature/test");
    expect(store.is_dirty).toBe(true);
    expect(store.pending_files).toBe(3);
    expect(store.has_remote).toBe(true);
    expect(store.has_upstream).toBe(true);
    expect(store.remote_url).toBe("git@github.com:user/repo.git");
    expect(store.ahead).toBe(2);
    expect(store.behind).toBe(1);
  });

  it("sets sync status", () => {
    const store = new GitStore();
    store.set_sync_status("committing");
    expect(store.sync_status).toBe("committing");
  });

  it("counts only conflicted files in conflict_count", () => {
    const store = new GitStore();
    expect(store.conflict_count).toBe(0);
    store.changed_files = [
      { path: "a.md", status: "modified" },
      { path: "b.md", status: "conflicted" },
      { path: "c.md", status: "untracked" },
      { path: "d.md", status: "conflicted" },
      { path: "e.md", status: "deleted" },
    ];
    expect(store.conflict_count).toBe(2);
  });

  it("sets last commit time", () => {
    const store = new GitStore();
    store.set_last_commit_time(1234567890);
    expect(store.last_commit_time).toBe(1234567890);
  });

  it("sets and clears error", () => {
    const store = new GitStore();
    store.set_error("something broke");
    expect(store.error).toBe("something broke");
    store.set_error(null);
    expect(store.error).toBeNull();
  });

  it("sets and clears selected commit", () => {
    const store = new GitStore();
    const commit = {
      hash: "abc123",
      short_hash: "abc",
      author: "test",
      timestamp_ms: 1000,
      message: "initial",
    };
    const diff = { additions: 5, deletions: 2, hunks: [] };
    store.set_loading_diff(true);
    expect(store.is_loading_diff).toBe(true);
    store.set_selected_commit(commit, diff, "# preview");
    expect(store.selected_commit).toEqual(commit);
    expect(store.selected_diff).toEqual(diff);
    expect(store.selected_file_content).toBe("# preview");
    expect(store.is_loading_diff).toBe(false);
  });

  it("sets and clears history", () => {
    const store = new GitStore();
    const commits = [
      {
        hash: "abc123",
        short_hash: "abc",
        author: "test",
        timestamp_ms: 1000,
        message: "initial",
      },
    ];
    store.set_loading_history(true);
    store.set_history(commits, "notes/test.md", {
      limit: 20,
      has_more: true,
    });
    expect(store.history).toEqual(commits);
    expect(store.history_note_path).toBe("notes/test.md");
    expect(store.history_limit).toBe(20);
    expect(store.has_more_history).toBe(true);
    expect(store.is_loading_history).toBe(true);

    store.clear_history();
    expect(store.history).toEqual([]);
    expect(store.history_note_path).toBeNull();
    expect(store.history_limit).toBe(0);
    expect(store.has_more_history).toBe(false);
    expect(store.is_loading_history).toBe(false);
  });

  it("restores cached history for a note path", () => {
    const store = new GitStore();
    const commits = [
      {
        hash: "abc123",
        short_hash: "abc",
        author: "test",
        timestamp_ms: 1000,
        message: "initial",
      },
    ];

    store.set_history(commits, "notes/test.md", {
      limit: 20,
      has_more: true,
    });
    store.clear_history();

    expect(store.restore_history_from_cache("notes/test.md", 20)).toBe(true);
    expect(store.history).toEqual(commits);
    expect(store.history_limit).toBe(20);
    expect(store.has_more_history).toBe(true);
  });

  it("preserves selected commit when extending history", () => {
    const store = new GitStore();
    const initial_commits = [
      {
        hash: "abc123",
        short_hash: "abc",
        author: "test",
        timestamp_ms: 1000,
        message: "initial",
      },
    ];
    const expanded_commits = [
      ...initial_commits,
      {
        hash: "def456",
        short_hash: "def",
        author: "test",
        timestamp_ms: 2000,
        message: "follow-up",
      },
    ];
    const diff = { additions: 2, deletions: 1, hunks: [] };

    store.set_history(initial_commits, "notes/test.md", {
      limit: 20,
      has_more: true,
    });
    const selected_commit = initial_commits[0];
    if (!selected_commit) {
      throw new Error("expected seeded commits");
    }
    store.set_selected_commit(selected_commit, diff, null);
    store.set_history(expanded_commits, "notes/test.md", {
      limit: 40,
      has_more: false,
      preserve_selection: true,
    });

    expect(store.selected_commit?.hash).toBe("abc123");
    expect(store.selected_diff).toEqual(diff);
    expect(store.history_limit).toBe(40);
  });

  it("invalidates cached history", () => {
    const store = new GitStore();
    store.set_history(
      [
        {
          hash: "abc123",
          short_hash: "abc",
          author: "test",
          timestamp_ms: 1000,
          message: "initial",
        },
      ],
      "notes/test.md",
      { limit: 20, has_more: true },
    );

    store.invalidate_history_cache();

    expect(store.history).toEqual([]);
    expect(store.restore_history_from_cache("notes/test.md", 20)).toBe(false);
  });

  it("reset forgets the timeline", () => {
    const store = new GitStore();
    store.set_timeline(
      [
        {
          hash: "x",
          short_hash: "x",
          author: "a",
          timestamp_ms: 0,
          message: "m",
        },
      ],
      "notes/a.md",
    );
    store.set_loading_timeline(true);

    store.reset();

    expect(store.timeline).toEqual([]);
    expect(store.timeline_note_path).toBeNull();
    expect(store.is_loading_timeline).toBe(false);
  });

  it.each([
    ["idle", true],
    ["error", true],
    ["committing", false],
    ["discarding", false],
    ["fetching", false],
    ["pushing", false],
    ["pulling", false],
  ] as const)("permits pull and push while %s: %s", (status, permitted) => {
    const store = new GitStore();
    store.set_sync_status(status);
    expect(store.can_pull_and_push).toBe(permitted);
  });

  it("permits no pull and no push while a pull is not finished", () => {
    const store = new GitStore();
    store.set_sync_status("error");
    store.set_pull_in_progress("merge");
    expect(store.can_pull_and_push).toBe(false);
  });

  it("resets all state", () => {
    const store = new GitStore();
    store.set_enabled(true);
    store.set_status("dev", true, 5, true, false, null, 3, 0);
    store.set_sync_status("pushing");
    store.set_last_commit_time(9999);
    store.set_error("err");
    store.set_loading_history(true);
    store.set_history(
      [
        {
          hash: "x",
          short_hash: "x",
          author: "a",
          timestamp_ms: 0,
          message: "m",
        },
      ],
      "p",
    );
    store.set_selected_commit(
      {
        hash: "x",
        short_hash: "x",
        author: "a",
        timestamp_ms: 0,
        message: "m",
      },
      { additions: 1, deletions: 0, hunks: [] },
      "preview",
    );

    store.reset();

    expect(store.enabled).toBe(false);
    expect(store.branch).toBe("main");
    expect(store.is_dirty).toBe(false);
    expect(store.pending_files).toBe(0);
    expect(store.sync_status).toBe("idle");
    expect(store.last_commit_time).toBeNull();
    expect(store.error).toBeNull();
    expect(store.history).toEqual([]);
    expect(store.history_note_path).toBeNull();
    expect(store.history_limit).toBe(0);
    expect(store.has_more_history).toBe(false);
    expect(store.is_loading_history).toBe(false);
    expect(store.is_loading_more_history).toBe(false);
    expect(store.selected_commit).toBeNull();
    expect(store.selected_diff).toBeNull();
    expect(store.selected_file_content).toBeNull();
    expect(store.is_loading_diff).toBe(false);
  });
});
