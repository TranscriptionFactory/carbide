import { invoke } from "@tauri-apps/api/core";
import type {
  BasesPort,
  BaseQuery,
  BaseQueryResults,
  PropertyInfo,
  BaseViewDefinition,
  SavedViewInfo,
} from "../ports";
import type { TrashedEntry } from "$lib/features/note";
import type { VaultId } from "$lib/shared/types/ids";

export function create_bases_tauri_adapter(): BasesPort {
  return {
    async list_properties(vault_id: VaultId): Promise<PropertyInfo[]> {
      return invoke("bases_list_properties", { vaultId: vault_id });
    },
    async query(
      vault_id: VaultId,
      query: BaseQuery,
    ): Promise<BaseQueryResults> {
      return invoke("bases_query", { vaultId: vault_id, query });
    },
    async count_many(
      vault_id: VaultId,
      queries: BaseQuery[],
    ): Promise<number[]> {
      return invoke("bases_count_many", { vaultId: vault_id, queries });
    },
    async save_view(
      vault_id: VaultId,
      path: string,
      view: BaseViewDefinition,
    ): Promise<void> {
      return invoke("bases_save_view", { vaultId: vault_id, path, view });
    },
    async load_view(
      vault_id: VaultId,
      path: string,
    ): Promise<BaseViewDefinition> {
      return invoke("bases_load_view", { vaultId: vault_id, path });
    },
    async list_views(vault_id: VaultId): Promise<SavedViewInfo[]> {
      return invoke("bases_list_views", { vaultId: vault_id });
    },
    async delete_view(vault_id: VaultId, path: string): Promise<TrashedEntry> {
      return invoke("bases_delete_view", { vaultId: vault_id, path });
    },
    async update_property(
      vault_id: VaultId,
      note_path: string,
      key: string,
      value: string,
    ): Promise<void> {
      return invoke("bases_update_property", {
        vaultId: vault_id,
        notePath: note_path,
        key,
        value,
      });
    },
    async seed_default_views(vault_id: VaultId): Promise<number> {
      return invoke("bases_seed_default_views", { vaultId: vault_id });
    },
  };
}
