import type { VaultId } from "$lib/shared/types/ids";

export type IndexedDailyNotes = {
  vault_id: VaultId;
  folder: string;
  paths: string[];
};

export class DailyNotesStore {
  private indexed = $state.raw<IndexedDailyNotes | null>(null);

  set_indexed(indexed: IndexedDailyNotes) {
    this.indexed = indexed;
  }

  indexed_paths(vault_id: VaultId | null, folder: string): string[] | null {
    if (this.indexed?.vault_id !== vault_id) return null;
    if (this.indexed.folder !== folder) return null;
    return this.indexed.paths;
  }
}
