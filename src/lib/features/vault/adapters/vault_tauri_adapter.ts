import type { VaultPort } from "$lib/features/vault/ports";
import { choose_vault_directory } from "$lib/features/vault/adapters/dialog_adapter";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";
import type { VaultId, VaultPath } from "$lib/shared/types/ids";
import type { Vault } from "$lib/shared/types/vault";

export function create_vault_tauri_adapter(): VaultPort {
  const invoke_vault = <Result>(
    command: string,
    payload?: Record<string, unknown>,
  ) => tauri_invoke<Result>(command, payload);
  const invoke_vault_args = <Result>(
    command: string,
    args: Record<string, unknown>,
  ) => tauri_invoke<Result>(command, { args });

  return {
    choose_vault: choose_vault_directory,
    async open_vault(vault_path: VaultPath) {
      return await invoke_vault_args<Vault>("open_vault", { vault_path });
    },
    async open_folder(vault_path: VaultPath) {
      return await invoke_vault_args<Vault>("open_folder", { vault_path });
    },
    async is_vault_folder(vault_path: VaultPath) {
      return await invoke_vault_args<boolean>("is_vault_folder", {
        vault_path,
      });
    },
    async promote_to_vault(vault_id: VaultId) {
      return await invoke_vault_args<Vault>("promote_to_vault", { vault_id });
    },
    async approve_vault_links(vault_id: string, links_hash: string) {
      await invoke_vault<null>("approve_vault_links", {
        vaultId: vault_id,
        linksHash: links_hash,
      });
    },
    async open_vault_by_id(vault_id: VaultId) {
      return await invoke_vault<Vault>("open_vault_by_id", {
        vaultId: vault_id,
      });
    },
    async list_vaults() {
      return await invoke_vault<Vault[]>("list_vaults");
    },
    async remove_vault(vault_id: VaultId) {
      await invoke_vault_args<undefined>("remove_vault_from_registry", {
        vault_id,
      });
    },
    async remember_last_vault(vault_id: VaultId) {
      await invoke_vault_args<undefined>("remember_last_vault", {
        vault_id,
      });
    },
    async get_last_vault_id() {
      return await invoke_vault<VaultId | null>("get_last_vault_id");
    },
    async resolve_file_to_vault(file_path: string) {
      return await invoke_vault<{
        vault_id: string;
        vault_path: string;
        relative_path: string;
      } | null>("resolve_file_to_vault", { filePath: file_path });
    },
    async refresh_note_count(vault_id: VaultId) {
      return await invoke_vault<number | null>("refresh_note_count", {
        vaultId: vault_id,
      });
    },
  };
}
