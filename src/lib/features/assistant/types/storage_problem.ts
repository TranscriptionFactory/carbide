export class DamagedFileError extends Error {
  constructor(
    readonly relative_path: string,
    readonly copy_path: string,
  ) {
    super(`${relative_path} is damaged. A copy is at ${copy_path}.`);
    this.name = "DamagedFileError";
  }
}

export type StorageAction = "read" | "save";

export interface StorageProblemNotice {
  failed(action: StorageAction, vault_id: string, error: unknown): void;
  recovered(action: StorageAction, vault_id: string): void;
}
