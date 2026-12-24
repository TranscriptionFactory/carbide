import type { VaultId } from "$lib/shared/types/ids";
import type { TrashedEntry } from "$lib/features/note";
import type { SavedQueryMeta } from "./types";

export interface SavedQueryPort {
  list(vault_id: VaultId): Promise<SavedQueryMeta[]>;
  read(vault_id: VaultId, relative_path: string): Promise<string>;
  write(
    vault_id: VaultId,
    relative_path: string,
    content: string,
  ): Promise<void>;
  move_to_trash(
    vault_id: VaultId,
    relative_path: string,
  ): Promise<TrashedEntry>;
}
