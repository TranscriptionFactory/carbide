import { describe, expect, it, vi } from "vitest";
import { GitService } from "$lib/features/git/application/git_service";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import type { GitPort } from "$lib/features/git/ports";
import type { GitCommit } from "$lib/features/git/types/git";
import { create_test_vault } from "../helpers/test_fixtures";

function commit(hash: string, message = hash): GitCommit {
  return {
    hash,
    short_hash: hash.slice(0, 7),
    author: "a",
    timestamp_ms: 1,
    message,
  };
}

function create_harness() {
  const log = vi.fn().mockResolvedValue([]);
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const git_store = new GitStore();
  const service = new GitService(
    { log } as unknown as GitPort,
    vault_store,
    git_store,
    new OpStore(),
    () => 1000,
    vi.fn(),
  );
  return { service, git_store, log };
}

describe("GitService.load_timeline", () => {
  it("fills the timeline slot for the note", async () => {
    const { service, git_store, log } = create_harness();
    log.mockResolvedValue([commit("aaa1111"), commit("bbb2222")]);

    await service.load_timeline("notes/a.md", 20);

    expect(log).toHaveBeenCalledWith(expect.anything(), "notes/a.md", 20);
    expect(git_store.timeline.map((c) => c.hash)).toEqual([
      "aaa1111",
      "bbb2222",
    ]);
    expect(git_store.timeline_note_path).toBe("notes/a.md");
    expect(git_store.is_loading_timeline).toBe(false);
  });

  it("leaves the version history slot and its cache untouched", async () => {
    const { service, git_store, log } = create_harness();
    git_store.set_history([commit("hist111")], "notes/other.md", { limit: 20 });
    git_store.set_selected_commit(commit("hist111"), null, "body");
    log.mockResolvedValue([commit("aaa1111")]);

    await service.load_timeline("notes/a.md", 20);

    expect(git_store.history.map((c) => c.hash)).toEqual(["hist111"]);
    expect(git_store.history_note_path).toBe("notes/other.md");
    expect(git_store.selected_commit?.hash).toBe("hist111");
    expect(git_store.restore_history_from_cache("notes/a.md", 1)).toBe(false);
  });

  it("drops a response that a newer request has superseded", async () => {
    const { service, git_store, log } = create_harness();
    let resolve_first: (commits: GitCommit[]) => void = () => {};
    log.mockImplementationOnce(
      () => new Promise<GitCommit[]>((resolve) => (resolve_first = resolve)),
    );
    log.mockResolvedValueOnce([commit("new2222")]);

    const first = service.load_timeline("notes/a.md", 20);
    await service.load_timeline("notes/b.md", 20);
    resolve_first([commit("old1111")]);
    await first;

    expect(git_store.timeline_note_path).toBe("notes/b.md");
    expect(git_store.timeline.map((c) => c.hash)).toEqual(["new2222"]);
  });

  it("records the error and keeps the timeline empty when git log fails", async () => {
    const { service, git_store, log } = create_harness();
    log.mockRejectedValue(new Error("boom"));

    await service.load_timeline("notes/a.md", 20);

    expect(git_store.timeline).toEqual([]);
    expect(git_store.error).toContain("boom");
    expect(git_store.is_loading_timeline).toBe(false);
  });

  it("is cleared when the history cache is invalidated by a commit", () => {
    const { git_store } = create_harness();
    git_store.set_timeline([commit("aaa1111")], "notes/a.md");

    git_store.invalidate_history_cache();

    expect(git_store.timeline).toEqual([]);
    expect(git_store.timeline_note_path).toBeNull();
  });
});
