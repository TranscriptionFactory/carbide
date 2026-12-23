import type { GitPort } from "$lib/features/git/ports";
import type { VaultStore } from "$lib/features/vault";
import type { GitStore } from "$lib/features/git/state/git_store.svelte";
import type { OpStore } from "$lib/app";
import type { GitPullStrategy } from "$lib/shared/types/editor_settings";
import type { VaultPath } from "$lib/shared/types/ids";
import {
  CHECKPOINT_PREFIX,
  type GitConflictVersion,
  type GitDiff,
  type GitRemoteResult,
} from "$lib/features/git/types/git";
import { error_message } from "$lib/shared/utils/error_message";

const VAULT_CHANGED_ERROR =
  "The vault changed before this git operation could run";

function vault_changed_failure() {
  return { status: "failed", error: VAULT_CHANGED_ERROR } as const;
}

function vault_changed_remote_failure(): GitRemoteResult {
  return { success: false, message: null, error: VAULT_CHANGED_ERROR };
}

function with_timeout<T>(
  promise: Promise<T>,
  ms: number,
  label: string,
): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(
        () => reject(new Error(`${label} timed out after ${ms / 1000}s`)),
        ms,
      ),
    ),
  ]);
}

type CommitRunResult =
  | { status: "committed"; sha: string }
  | { status: "skipped" }
  | { status: "no_repo" }
  | { status: "failed"; error: string };

export type GitInitResult =
  | { status: "initialized" }
  | { status: "already_repo" }
  | { status: "failed"; error: string };

export type GitDiscardResult =
  | { status: "discarded"; paths: string[] }
  | { status: "failed"; error: string };

export type GitPullStepResult =
  | { status: "done" }
  | { status: "failed"; error: string };

// `sha` is the commit an end-of-turn diff anchors to. It is carried here
// rather than re-derived later because HEAD can move underneath a caller
// (the autocommit reactor commits on its own schedule), and an anchor read
// after the fact is not the anchor that was taken. `skipped` still carries
// one: nothing was committed because the tree already matched HEAD, so HEAD
// *is* the pre-operation state. It is null only for an unborn branch, where
// no commit exists to anchor to at all.
export type GitCheckpointResult =
  | { status: "created"; sha: string }
  | { status: "skipped"; sha: string | null }
  | { status: "no_repo" }
  | { status: "failed"; error: string }
  | { status: "created"; sha: string; warning: string };

export class GitService {
  private op_chain: Promise<void> = Promise.resolve();
  private timeline_request = 0;
  private history_request = 0;

  constructor(
    private readonly git_port: GitPort,
    private readonly vault_store: VaultStore,
    private readonly git_store: GitStore,
    private readonly op_store: OpStore,
    private readonly now_ms: () => number,
    private readonly suppress_watcher: (path: string) => void,
  ) {}

  // The vault is bound when the operation enters the queue, because its paths
  // belong to that vault and can name other files in the vault that is open
  // when its turn comes.
  private async serialize<T>(
    run: (vault_path: VaultPath) => Promise<T>,
    when_vault_changed: () => T,
  ): Promise<T> {
    const vault_path = this.get_vault_path();
    const run_if_open = async () =>
      this.is_open(vault_path) ? run(vault_path) : when_vault_changed();
    return new Promise<T>((resolve, reject) => {
      this.op_chain = this.op_chain.then(() =>
        run_if_open().then(resolve, reject),
      );
    });
  }

  private get_vault_path(): VaultPath {
    const vault_path = this.vault_store.vault?.path;
    if (!vault_path) throw new Error("No vault open");
    return vault_path;
  }

  private is_open(vault_path: VaultPath): boolean {
    return this.vault_store.vault?.path === vault_path;
  }

  private update_store(
    vault_path: VaultPath,
    update: (store: GitStore) => void,
  ): void {
    if (this.is_open(vault_path)) update(this.git_store);
  }

  private format_auto_commit_message(paths: string[]): string {
    const timestamp = new Date(this.now_ms()).toISOString();
    const unique_titles = Array.from(
      new Set(paths.map((path) => this.extract_note_title(path))),
    );
    if (unique_titles.length === 0) {
      return `Update: workspace (${timestamp})`;
    }
    if (unique_titles.length === 1) {
      const only_title = unique_titles[0] ?? "workspace";
      return `Update: ${only_title} (${timestamp})`;
    }
    if (unique_titles.length <= 3) {
      return `Update: ${unique_titles.join(", ")} (${timestamp})`;
    }
    const head = unique_titles.slice(0, 3).join(", ");
    return `Update: ${head} +${String(unique_titles.length - 3)} more (${timestamp})`;
  }

  private extract_note_title(path: string): string {
    return path.split("/").pop()?.replace(/\.md$/, "") ?? path;
  }

  private format_checkpoint_tag(description: string): string {
    const normalized = description
      .trim()
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40);
    const base = normalized || "checkpoint";
    return `checkpoint-${base}-${String(this.now_ms())}`;
  }

  // Null on an unborn branch, where the log is empty because no commit exists.
  private async head_sha(vault_path: VaultPath): Promise<string | null> {
    try {
      const [head] = await this.git_port.log(vault_path, null, 1);
      return head?.hash ?? null;
    } catch {
      return null;
    }
  }

  private is_nothing_to_commit_error(error: unknown): boolean {
    const text = error_message(error).toLowerCase();
    return text.includes("nothing to commit");
  }

  private fail_when_no_repository(op_key: string): CommitRunResult {
    this.op_store.start(op_key, this.now_ms());
    this.op_store.fail(op_key, "No git repository");
    return { status: "no_repo" };
  }

  private begin_git_mutation(op_key: string): void {
    this.op_store.start(op_key, this.now_ms());
    this.git_store.set_sync_status("committing");
    this.git_store.set_error(null);
  }

  private async finish_git_mutation_success(
    vault_path: VaultPath,
    op_key: string,
    options?: {
      track_last_commit?: boolean;
      invalidate_history_cache?: boolean;
    },
  ): Promise<void> {
    this.update_store(vault_path, (store) => {
      store.set_sync_status("idle");
      if (options?.track_last_commit) {
        store.set_last_commit_time(this.now_ms());
      }
      if (options?.invalidate_history_cache) {
        store.invalidate_history_cache();
      }
    });
    this.op_store.succeed(op_key);
    await this.load_status(vault_path);
  }

  private fail_git_mutation(
    vault_path: VaultPath,
    op_key: string,
    error: string,
  ): void {
    this.update_store(vault_path, (store) => {
      store.set_sync_status("error");
      store.set_error(error);
    });
    this.op_store.fail(op_key, error);
  }

  private async run_commit(
    vault_path: VaultPath,
    op_key: string,
    message: string,
    files: string[] | null,
    allow_delete = true,
  ): Promise<CommitRunResult> {
    const has_repo = await this.git_port.has_repo(vault_path);
    if (!this.is_open(vault_path)) return vault_changed_failure();
    if (!has_repo) {
      return this.fail_when_no_repository(op_key);
    }

    this.begin_git_mutation(op_key);

    try {
      const sha = allow_delete
        ? await this.git_port.stage_and_commit(vault_path, message, files)
        : await this.git_port.auto_commit(vault_path, message, files);
      await this.finish_git_mutation_success(vault_path, op_key, {
        track_last_commit: true,
        invalidate_history_cache: true,
      });
      return { status: "committed", sha };
    } catch (err) {
      if (this.is_nothing_to_commit_error(err)) {
        await this.finish_git_mutation_success(vault_path, op_key);
        return { status: "skipped" };
      }
      const msg = error_message(err);
      this.fail_git_mutation(vault_path, op_key, msg);
      await this.load_status(vault_path);
      return { status: "failed", error: msg };
    }
  }

  async check_repo() {
    const vault_path = this.vault_store.vault?.path;
    if (!vault_path) {
      this.git_store.reset();
      return;
    }
    const has_repo = await this.git_port
      .has_repo(vault_path)
      .catch(() => false);
    if (!this.is_open(vault_path)) return;
    if (!has_repo) {
      this.git_store.reset();
      return;
    }
    this.git_store.set_enabled(true);
    await this.load_status(vault_path);
  }

  async get_git_info_for_path(
    vault_path: VaultPath,
  ): Promise<{ branch: string; is_dirty: boolean } | null> {
    try {
      const has_repo = await this.git_port.has_repo(vault_path);
      if (!has_repo) return null;
      const status = await this.git_port.status(vault_path);
      return { branch: status.branch, is_dirty: status.is_dirty };
    } catch {
      return null;
    }
  }

  async init_repo(): Promise<GitInitResult> {
    const vault_path = this.get_vault_path();
    this.op_store.start("git.init", this.now_ms());
    this.git_store.set_error(null);
    try {
      const has_repo = await this.git_port.has_repo(vault_path);
      if (!has_repo) {
        if (!this.is_open(vault_path)) {
          this.op_store.fail("git.init", VAULT_CHANGED_ERROR);
          return vault_changed_failure();
        }
        await this.git_port.init_repo(vault_path);
      }
      this.update_store(vault_path, (store) => {
        store.set_enabled(true);
      });
      this.op_store.succeed("git.init");
      await this.load_status(vault_path);
      return { status: has_repo ? "already_repo" : "initialized" };
    } catch (err) {
      const msg = error_message(err);
      this.update_store(vault_path, (store) => {
        store.set_error(msg);
      });
      this.op_store.fail("git.init", msg);
      return { status: "failed", error: msg };
    }
  }

  async refresh_status() {
    await this.load_status(this.get_vault_path());
  }

  private async load_status(vault_path: VaultPath) {
    if (!this.is_open(vault_path)) return;
    this.op_store.start("git.status", this.now_ms());
    try {
      const status = await this.git_port.status(vault_path);
      this.update_store(vault_path, (store) => {
        store.set_status(
          status.branch,
          status.is_dirty,
          status.files.length,
          status.has_remote,
          status.has_upstream,
          status.remote_url,
          status.ahead,
          status.behind,
          status.files,
        );
        store.set_pull_in_progress(status.pull_in_progress);
      });
      this.op_store.succeed("git.status");
    } catch (err) {
      const msg = error_message(err);
      this.update_store(vault_path, (store) => {
        store.set_error(msg);
      });
      this.op_store.fail("git.status", msg);
    }
  }

  async auto_commit(paths: string[]) {
    return this.serialize(
      async (vault_path) => {
        const message = this.format_auto_commit_message(paths);
        const commit_paths = paths.length > 0 ? paths : null;
        await this.run_commit(
          vault_path,
          "git.commit",
          message,
          commit_paths,
          false,
        );
      },
      () => undefined,
    );
  }

  private async inner_commit_all(vault_path: VaultPath) {
    const timestamp = new Date(this.now_ms()).toISOString();
    await this.run_commit(
      vault_path,
      "git.commit",
      `Update: manual (${timestamp})`,
      null,
    );
  }

  async commit_all() {
    return this.serialize(
      (vault_path) => this.inner_commit_all(vault_path),
      () => undefined,
    );
  }

  async commit_staged(message: string, staged_paths: string[]) {
    return this.serialize<CommitRunResult>(async (vault_path) => {
      const result = await this.run_commit(
        vault_path,
        "git.commit_staged",
        message,
        staged_paths,
      );
      if (result.status === "committed") {
        this.update_store(vault_path, (store) => {
          store.unstage_all();
        });
      }
      return result;
    }, vault_changed_failure);
  }

  async create_checkpoint(description: string): Promise<GitCheckpointResult> {
    return this.serialize<GitCheckpointResult>(async (vault_path) => {
      const message = `${CHECKPOINT_PREFIX} ${description}`;
      const result = await this.run_commit(
        vault_path,
        "git.checkpoint",
        message,
        null,
      );
      if (result.status === "no_repo") {
        return { status: "no_repo" };
      }
      if (result.status === "skipped") {
        return { status: "skipped", sha: await this.head_sha(vault_path) };
      }
      if (result.status === "failed") {
        return { status: "failed", error: result.error };
      }
      // The commit landed even when the tag does not, so the anchor is still
      // sound. Never anchor on the tag itself for exactly this reason.
      if (!this.is_open(vault_path)) {
        return {
          status: "created",
          sha: result.sha,
          warning: VAULT_CHANGED_ERROR,
        };
      }

      try {
        const tag_name = this.format_checkpoint_tag(description);
        await this.git_port.create_tag(vault_path, tag_name, message);
        return { status: "created", sha: result.sha };
      } catch (err) {
        const msg = error_message(err);
        this.update_store(vault_path, (store) => {
          store.set_error(msg);
        });
        return { status: "created", sha: result.sha, warning: msg };
      }
    }, vault_changed_failure);
  }

  async load_history(note_path: string | null, limit: number) {
    const request = ++this.history_request;
    if (this.git_store.restore_history_from_cache(note_path, limit)) {
      return;
    }

    const vault_path = this.get_vault_path();
    const is_current = () =>
      request === this.history_request && this.is_open(vault_path);
    this.op_store.start("git.history", this.now_ms());
    this.git_store.set_loading_history(true);
    try {
      const commits = await with_timeout(
        this.git_port.log(vault_path, note_path, limit),
        15_000,
        "git log",
      );
      if (!is_current()) return;
      this.git_store.set_history(commits, note_path, {
        limit,
        has_more: commits.length >= limit,
      });
      this.op_store.succeed("git.history");
    } catch (err) {
      if (!is_current()) return;
      const msg = error_message(err);
      this.git_store.set_error(msg);
      this.op_store.fail("git.history", msg);
    } finally {
      if (is_current()) this.git_store.set_loading_history(false);
    }
  }

  async load_timeline(note_path: string, limit: number) {
    const request = ++this.timeline_request;
    const vault_path = this.get_vault_path();
    const is_current = () =>
      request === this.timeline_request && this.is_open(vault_path);
    this.git_store.set_loading_timeline(true);
    try {
      const commits = await with_timeout(
        this.git_port.log(vault_path, note_path, limit),
        15_000,
        "git log",
      );
      if (is_current()) {
        this.git_store.set_timeline(commits, note_path);
      }
    } catch (err) {
      if (is_current()) {
        this.git_store.set_error(error_message(err));
      }
    } finally {
      if (is_current()) {
        this.git_store.set_loading_timeline(false);
      }
    }
  }

  async load_more_history(note_path: string | null, page_size = 20) {
    if (
      this.git_store.is_loading_history ||
      this.git_store.is_loading_more_history
    ) {
      return;
    }

    if (this.git_store.history_note_path !== note_path) {
      await this.load_history(note_path, page_size);
      return;
    }

    if (!this.git_store.has_more_history) {
      return;
    }

    const request = ++this.history_request;
    const next_limit = this.git_store.history_limit + page_size;
    const vault_path = this.get_vault_path();
    const is_current = () =>
      request === this.history_request && this.is_open(vault_path);
    this.op_store.start("git.history_more", this.now_ms());
    this.git_store.set_loading_more_history(true);
    try {
      const commits = await with_timeout(
        this.git_port.log(vault_path, note_path, next_limit),
        15_000,
        "git log",
      );
      if (!is_current()) return;
      this.git_store.set_history(commits, note_path, {
        limit: next_limit,
        has_more: commits.length >= next_limit,
        preserve_selection: true,
      });
      this.op_store.succeed("git.history_more");
    } catch (err) {
      if (!is_current()) return;
      const msg = error_message(err);
      this.git_store.set_error(msg);
      this.op_store.fail("git.history_more", msg);
    } finally {
      if (is_current()) this.git_store.set_loading_more_history(false);
    }
  }

  async get_diff(commit_a: string, commit_b: string, file_path: string | null) {
    const vault_path = this.get_vault_path();
    return await this.git_port.diff(vault_path, commit_a, commit_b, file_path);
  }

  async get_working_diff(
    file_path: string | null,
    base_ref?: string | null,
  ): Promise<GitDiff> {
    const vault_path = this.get_vault_path();
    return await this.git_port.diff_working(vault_path, file_path, base_ref);
  }

  async get_file_at_commit(file_path: string, commit_hash: string) {
    const vault_path = this.get_vault_path();
    return await this.git_port.show_file_at_commit(
      vault_path,
      file_path,
      commit_hash,
    );
  }

  async restore_version(
    file_path: string,
    commit_hash: string,
    expected_content?: string,
  ) {
    const run = async (vault_path: VaultPath) => {
      this.begin_git_mutation("git.restore");
      try {
        await this.git_port.restore_file(
          vault_path,
          file_path,
          commit_hash,
          expected_content,
        );
        await this.finish_git_mutation_success(vault_path, "git.restore", {
          track_last_commit: expected_content === undefined,
          invalidate_history_cache: true,
        });
      } catch (err) {
        if (this.is_nothing_to_commit_error(err)) {
          await this.finish_git_mutation_success(vault_path, "git.restore");
          return;
        }
        const msg = error_message(err);
        this.fail_git_mutation(vault_path, "git.restore", msg);
        if (expected_content !== undefined) throw err;
      }
    };
    return this.serialize(run, () => {
      if (expected_content !== undefined) throw new Error(VAULT_CHANGED_ERROR);
    });
  }

  async discard_file(file_path: string): Promise<GitDiscardResult> {
    return this.serialize<GitDiscardResult>(
      (vault_path) =>
        this.run_discard(vault_path, [file_path], async () => {
          await this.git_port.discard_file(vault_path, file_path);
          return [file_path];
        }),
      vault_changed_failure,
    );
  }

  async discard_all(paths: string[]): Promise<GitDiscardResult> {
    if (paths.length === 0) {
      return { status: "discarded", paths: [] };
    }
    return this.serialize<GitDiscardResult>(
      (vault_path) =>
        this.run_discard(vault_path, paths, () =>
          this.git_port.discard_all(vault_path, paths),
        ),
      vault_changed_failure,
    );
  }

  // Discard rewrites the worktree from HEAD without committing, so the history
  // cache stays valid. Suppression is armed inside the serialized block, right
  // before the write, because it is one-shot and short-lived.
  private async run_discard(
    vault_path: VaultPath,
    paths: string[],
    discard: () => Promise<string[]>,
  ): Promise<GitDiscardResult> {
    this.op_store.start("git.discard", this.now_ms());
    this.git_store.set_sync_status("discarding");
    this.git_store.set_error(null);

    try {
      for (const path of paths) {
        this.suppress_watcher(path);
      }
      const discarded = await discard();
      this.update_store(vault_path, (store) => {
        for (const path of discarded) {
          store.unstage_file(path);
        }
        store.set_sync_status("idle");
      });
      this.op_store.succeed("git.discard");
      await this.load_status(vault_path);
      return { status: "discarded", paths: discarded };
    } catch (err) {
      const msg = error_message(err);
      this.fail_git_mutation(vault_path, "git.discard", msg);
      return { status: "failed", error: msg };
    }
  }

  private async inner_push(vault_path: VaultPath): Promise<GitRemoteResult> {
    if (!this.is_open(vault_path)) return vault_changed_remote_failure();
    this.op_store.start("git.push", this.now_ms());
    this.git_store.set_sync_status("pushing");
    this.git_store.set_error(null);
    try {
      const result = this.git_store.has_upstream
        ? await this.git_port.push(vault_path)
        : await this.git_port.push_with_upstream(
            vault_path,
            this.git_store.branch,
          );
      if (!result.success) {
        this.fail_git_mutation(
          vault_path,
          "git.push",
          result.error ?? "Push failed",
        );
        return result;
      }
      this.update_store(vault_path, (store) => {
        store.set_sync_status("idle");
      });
      this.op_store.succeed("git.push");
      await this.load_status(vault_path);
      return result;
    } catch (err) {
      const msg = error_message(err);
      this.fail_git_mutation(vault_path, "git.push", msg);
      return { success: false, message: null, error: msg };
    }
  }

  async push() {
    return this.serialize(
      (vault_path) => this.inner_push(vault_path),
      vault_changed_remote_failure,
    );
  }

  private async inner_pull(
    vault_path: VaultPath,
    strategy: GitPullStrategy,
    skip_refresh = false,
  ): Promise<GitRemoteResult> {
    if (!this.is_open(vault_path)) return vault_changed_remote_failure();
    this.op_store.start("git.pull", this.now_ms());
    this.git_store.set_sync_status("pulling");
    this.git_store.set_error(null);
    try {
      const result = await this.git_port.pull(vault_path, strategy);
      if (!result.success) {
        this.fail_git_mutation(
          vault_path,
          "git.pull",
          result.error ?? "Pull failed",
        );
        await this.load_status(vault_path);
        return result;
      }
      this.update_store(vault_path, (store) => {
        store.set_sync_status("idle");
        store.invalidate_history_cache();
      });
      this.op_store.succeed("git.pull");
      if (!skip_refresh) {
        await this.load_status(vault_path);
      }
      return result;
    } catch (err) {
      const msg = error_message(err);
      this.fail_git_mutation(vault_path, "git.pull", msg);
      return { success: false, message: null, error: msg };
    }
  }

  async pull(strategy: GitPullStrategy = "merge") {
    return this.serialize(
      (vault_path) => this.inner_pull(vault_path, strategy),
      vault_changed_remote_failure,
    );
  }

  // Suppression is one-shot, so a path is armed only for the step that writes it.
  private async run_pull_step(
    op_key: string,
    step: (vault_path: VaultPath) => Promise<void>,
    options?: { invalidate_history_cache?: boolean },
  ): Promise<GitPullStepResult> {
    return this.serialize<GitPullStepResult>(async (vault_path) => {
      this.op_store.start(op_key, this.now_ms());
      this.git_store.set_error(null);
      try {
        await step(vault_path);
        await this.finish_git_mutation_success(vault_path, op_key, options);
        return { status: "done" };
      } catch (err) {
        const msg = error_message(err);
        this.fail_git_mutation(vault_path, op_key, msg);
        await this.load_status(vault_path);
        return { status: "failed", error: msg };
      }
    }, vault_changed_failure);
  }

  async resolve_conflict(path: string, version: GitConflictVersion) {
    return this.run_pull_step("git.resolve_conflict", (vault_path) => {
      this.suppress_watcher(path);
      return this.git_port.resolve_conflict(vault_path, path, version);
    });
  }

  async mark_resolved(path: string) {
    return this.run_pull_step("git.resolve_conflict", (vault_path) =>
      this.git_port.mark_resolved(vault_path, path),
    );
  }

  async finish_pull() {
    return this.run_pull_step(
      "git.finish_pull",
      (vault_path) => this.git_port.finish_pull(vault_path),
      { invalidate_history_cache: true },
    );
  }

  async cancel_pull() {
    return this.run_pull_step(
      "git.cancel_pull",
      (vault_path) => this.git_port.cancel_pull(vault_path),
      { invalidate_history_cache: true },
    );
  }

  async fetch_remote() {
    return this.serialize<GitRemoteResult>(async (vault_path) => {
      this.op_store.start("git.fetch", this.now_ms());
      this.git_store.set_sync_status("fetching");
      this.git_store.set_error(null);
      try {
        const result = await this.git_port.fetch(vault_path);
        if (!result.success) {
          this.fail_git_mutation(
            vault_path,
            "git.fetch",
            result.error ?? "Fetch failed",
          );
          return result;
        }
        this.update_store(vault_path, (store) => {
          store.set_sync_status("idle");
        });
        this.op_store.succeed("git.fetch");
        await this.load_status(vault_path);
        return result;
      } catch (err) {
        const msg = error_message(err);
        this.fail_git_mutation(vault_path, "git.fetch", msg);
        return { success: false, message: null, error: msg };
      }
    }, vault_changed_remote_failure);
  }

  async add_remote(url: string) {
    const vault_path = this.get_vault_path();
    this.op_store.start("git.add_remote", this.now_ms());
    this.git_store.set_error(null);
    try {
      const result = await this.git_port.add_remote(vault_path, url);
      if (!result.success) {
        this.update_store(vault_path, (store) => {
          store.set_error(result.error);
        });
        this.op_store.fail(
          "git.add_remote",
          result.error ?? "Failed to add remote",
        );
        return result;
      }
      this.op_store.succeed("git.add_remote");
      await this.load_status(vault_path);
      return result;
    } catch (err) {
      const msg = error_message(err);
      this.update_store(vault_path, (store) => {
        store.set_error(msg);
      });
      this.op_store.fail("git.add_remote", msg);
      return { success: false, message: null, error: msg };
    }
  }

  async set_remote_url(url: string) {
    const vault_path = this.get_vault_path();
    this.op_store.start("git.set_remote_url", this.now_ms());
    this.git_store.set_error(null);
    try {
      const result = await this.git_port.set_remote_url(vault_path, url);
      if (!result.success) {
        this.update_store(vault_path, (store) => {
          store.set_error(result.error);
        });
        this.op_store.fail(
          "git.set_remote_url",
          result.error ?? "Failed to update remote URL",
        );
        return result;
      }
      this.op_store.succeed("git.set_remote_url");
      await this.load_status(vault_path);
      return result;
    } catch (err) {
      const msg = error_message(err);
      this.update_store(vault_path, (store) => {
        store.set_error(msg);
      });
      this.op_store.fail("git.set_remote_url", msg);
      return { success: false, message: null, error: msg };
    }
  }

  async sync(strategy: GitPullStrategy = "merge") {
    return this.serialize<GitRemoteResult>(async (vault_path) => {
      this.op_store.start("git.sync", this.now_ms());
      this.git_store.set_error(null);
      try {
        const status = await this.git_port.status(vault_path);
        if (!this.is_open(vault_path)) {
          this.op_store.fail("git.sync", VAULT_CHANGED_ERROR);
          return vault_changed_remote_failure();
        }
        if (!status.has_remote) {
          this.op_store.fail("git.sync", "No remote configured");
          return {
            success: false,
            message: null,
            error: "No remote configured",
          };
        }

        if (status.is_dirty) {
          await this.inner_commit_all(vault_path);
        }

        const pull_result = await this.inner_pull(vault_path, strategy, true);
        if (!pull_result.success) {
          this.op_store.fail("git.sync", pull_result.error ?? "Pull failed");
          return pull_result;
        }

        const push_result = await this.inner_push(vault_path);
        if (push_result.success) {
          this.op_store.succeed("git.sync");
        } else {
          this.op_store.fail("git.sync", push_result.error ?? "Push failed");
        }
        return push_result;
      } catch (err) {
        const msg = error_message(err);
        this.fail_git_mutation(vault_path, "git.sync", msg);
        return { success: false, message: null, error: msg };
      }
    }, vault_changed_remote_failure);
  }
}
