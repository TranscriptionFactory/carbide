import type { VaultPath } from "$lib/shared/types/ids";
import type { GitPullStrategy } from "$lib/shared/types/editor_settings";
import type {
  GitCommit,
  GitConflictVersion,
  GitDiff,
  GitRemoteResult,
  GitStatus,
} from "$lib/features/git/types/git";

export interface GitPort {
  has_repo(vault_path: VaultPath): Promise<boolean>;
  init_repo(vault_path: VaultPath): Promise<void>;
  status(vault_path: VaultPath): Promise<GitStatus>;
  stage_and_commit(
    vault_path: VaultPath,
    message: string,
    files: string[] | null,
  ): Promise<string>;
  // Same commit, minus the authority to stage a deletion for a path that is
  // merely absent. Autocommit's path list is captured seconds before it runs.
  auto_commit(
    vault_path: VaultPath,
    message: string,
    files: string[] | null,
  ): Promise<string>;
  log(
    vault_path: VaultPath,
    file_path: string | null,
    limit: number,
  ): Promise<GitCommit[]>;
  diff(
    vault_path: VaultPath,
    commit_a: string,
    commit_b: string,
    file_path: string | null,
  ): Promise<GitDiff>;
  // `base_ref` pins the diff to a specific commit instead of whatever HEAD
  // happens to be at read time. Omitting it keeps the HEAD behaviour every
  // existing caller relies on.
  diff_working(
    vault_path: VaultPath,
    file_path: string | null,
    base_ref?: string | null,
  ): Promise<GitDiff>;
  show_file_at_commit(
    vault_path: VaultPath,
    file_path: string,
    commit_hash: string,
  ): Promise<string>;
  restore_file(
    vault_path: VaultPath,
    file_path: string,
    commit_hash: string,
    expected_content?: string,
  ): Promise<string>;
  discard_file(vault_path: VaultPath, file_path: string): Promise<void>;
  discard_all(vault_path: VaultPath, paths: string[]): Promise<string[]>;
  create_tag(
    vault_path: VaultPath,
    name: string,
    message: string,
  ): Promise<void>;
  push(vault_path: VaultPath): Promise<GitRemoteResult>;
  fetch(vault_path: VaultPath): Promise<GitRemoteResult>;
  pull(
    vault_path: VaultPath,
    strategy: GitPullStrategy,
  ): Promise<GitRemoteResult>;
  resolve_conflict(
    vault_path: VaultPath,
    file_path: string,
    version: GitConflictVersion,
  ): Promise<void>;
  mark_resolved(vault_path: VaultPath, file_path: string): Promise<void>;
  finish_pull(vault_path: VaultPath): Promise<void>;
  cancel_pull(vault_path: VaultPath): Promise<void>;
  add_remote(vault_path: VaultPath, url: string): Promise<GitRemoteResult>;
  set_remote_url(vault_path: VaultPath, url: string): Promise<GitRemoteResult>;
  push_with_upstream(
    vault_path: VaultPath,
    branch: string,
  ): Promise<GitRemoteResult>;
}
