import type { GitPort } from "$lib/features/git/ports";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";
import type { GitPullStrategy } from "$lib/shared/types/editor_settings";
import type { VaultPath } from "$lib/shared/types/ids";
import type {
  GitCommit,
  GitConflictVersion,
  GitDiff,
  GitRemoteResult,
  GitStatus,
} from "$lib/features/git/types/git";

export function create_git_tauri_adapter(): GitPort {
  const invoke_git = <Result>(
    command: string,
    payload: Record<string, unknown>,
  ) => tauri_invoke<Result>(command, payload);

  return {
    async has_repo(vault_path: VaultPath) {
      return await invoke_git<boolean>("git_has_repo", {
        vaultPath: vault_path,
      });
    },
    async init_repo(vault_path: VaultPath) {
      await invoke_git<undefined>("git_init_repo", {
        vaultPath: vault_path,
      });
    },
    async status(vault_path: VaultPath) {
      return await invoke_git<GitStatus>("git_status", {
        vaultPath: vault_path,
      });
    },
    async stage_and_commit(
      vault_path: VaultPath,
      message: string,
      files: string[] | null,
    ) {
      return await invoke_git<string>("git_stage_and_commit", {
        vaultPath: vault_path,
        message,
        files,
      });
    },
    async auto_commit(
      vault_path: VaultPath,
      message: string,
      files: string[] | null,
    ) {
      return await invoke_git<string>("git_auto_commit", {
        vaultPath: vault_path,
        message,
        files,
      });
    },
    async log(vault_path: VaultPath, file_path: string | null, limit: number) {
      return await invoke_git<GitCommit[]>("git_log", {
        vaultPath: vault_path,
        filePath: file_path,
        limit,
      });
    },
    async diff(
      vault_path: VaultPath,
      commit_a: string,
      commit_b: string,
      file_path: string | null,
    ) {
      return await invoke_git<GitDiff>("git_diff", {
        vaultPath: vault_path,
        commitA: commit_a,
        commitB: commit_b,
        filePath: file_path,
      });
    },
    async diff_working(
      vault_path: VaultPath,
      file_path: string | null,
      base_ref?: string | null,
    ) {
      return await invoke_git<GitDiff>("git_diff_working_tree", {
        vaultPath: vault_path,
        filePath: file_path,
        baseRef: base_ref ?? null,
      });
    },
    async show_file_at_commit(
      vault_path: VaultPath,
      file_path: string,
      commit_hash: string,
    ) {
      return await invoke_git<string>("git_show_file_at_commit", {
        vaultPath: vault_path,
        filePath: file_path,
        commitHash: commit_hash,
      });
    },
    async restore_file(
      vault_path: VaultPath,
      file_path: string,
      commit_hash: string,
      expected_content?: string,
    ) {
      return await invoke_git<string>("git_restore_file", {
        expectedContent: expected_content,
        vaultPath: vault_path,
        filePath: file_path,
        commitHash: commit_hash,
      });
    },
    async discard_file(vault_path: VaultPath, file_path: string) {
      await invoke_git<undefined>("git_discard_file", {
        vaultPath: vault_path,
        filePath: file_path,
      });
    },
    async discard_all(vault_path: VaultPath, paths: string[]) {
      return await invoke_git<string[]>("git_discard_all", {
        vaultPath: vault_path,
        paths,
      });
    },
    async create_tag(vault_path: VaultPath, name: string, message: string) {
      await invoke_git<undefined>("git_create_tag", {
        vaultPath: vault_path,
        name,
        message,
      });
    },
    async push(vault_path: VaultPath) {
      return await invoke_git<GitRemoteResult>("git_push", {
        vaultPath: vault_path,
      });
    },
    async fetch(vault_path: VaultPath) {
      return await invoke_git<GitRemoteResult>("git_fetch", {
        vaultPath: vault_path,
      });
    },
    async pull(vault_path: VaultPath, strategy: GitPullStrategy) {
      return await invoke_git<GitRemoteResult>("git_pull", {
        vaultPath: vault_path,
        strategy,
      });
    },
    async resolve_conflict(
      vault_path: VaultPath,
      file_path: string,
      version: GitConflictVersion,
    ) {
      await invoke_git<undefined>("git_resolve_conflict", {
        vaultPath: vault_path,
        filePath: file_path,
        version,
      });
    },
    async mark_resolved(vault_path: VaultPath, file_path: string) {
      await invoke_git<undefined>("git_mark_resolved", {
        vaultPath: vault_path,
        filePath: file_path,
      });
    },
    async finish_pull(vault_path: VaultPath) {
      await invoke_git<undefined>("git_finish_pull", {
        vaultPath: vault_path,
      });
    },
    async cancel_pull(vault_path: VaultPath) {
      await invoke_git<undefined>("git_cancel_pull", {
        vaultPath: vault_path,
      });
    },
    async add_remote(vault_path: VaultPath, url: string) {
      return await invoke_git<GitRemoteResult>("git_add_remote", {
        vaultPath: vault_path,
        url,
      });
    },
    async set_remote_url(vault_path: VaultPath, url: string) {
      return await invoke_git<GitRemoteResult>("git_set_remote_url", {
        vaultPath: vault_path,
        url,
      });
    },
    async push_with_upstream(vault_path: VaultPath, branch: string) {
      return await invoke_git<GitRemoteResult>("git_push_with_upstream", {
        vaultPath: vault_path,
        branch,
      });
    },
  };
}
