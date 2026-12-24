import type { VaultId, VaultPath } from "$lib/shared/types/ids";
import type { Vault } from "$lib/shared/types/vault";

export type FileVaultResolution = {
  vault_id: string;
  vault_path: string;
  relative_path: string;
};

export interface VaultPort {
  choose_vault(): Promise<VaultPath | null>;
  open_vault(vault_path: VaultPath): Promise<Vault>;
  open_vault_by_id(vault_id: VaultId): Promise<Vault>;
  open_folder(vault_path: VaultPath): Promise<Vault>;
  is_vault_folder(vault_path: VaultPath): Promise<boolean>;
  promote_to_vault(vault_id: VaultId): Promise<Vault>;
  approve_vault_links(vault_id: string, links_hash: string): Promise<void>;
  list_vaults(): Promise<Vault[]>;
  remove_vault(vault_id: VaultId): Promise<void>;
  remember_last_vault(vault_id: VaultId): Promise<void>;
  get_last_vault_id(): Promise<VaultId | null>;
  resolve_file_to_vault(file_path: string): Promise<FileVaultResolution | null>;
  refresh_note_count(vault_id: VaultId): Promise<number | null>;
}

export interface VaultSettingsPort {
  get_vault_setting<T>(vault_id: VaultId, key: string): Promise<T | null>;
  set_vault_setting(
    vault_id: VaultId,
    key: string,
    value: unknown,
  ): Promise<void>;
  get_local_setting<T>(vault_id: VaultId, key: string): Promise<T | null>;
  set_local_setting(
    vault_id: VaultId,
    key: string,
    value: unknown,
  ): Promise<void>;
}
