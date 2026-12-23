// `is_partial`: the valid entries of the file are still in it.
export class DamagedFileError extends Error {
  readonly is_partial: boolean;

  constructor(
    readonly relative_path: string,
    readonly copy_path: string,
    { is_partial = false }: { is_partial?: boolean } = {},
  ) {
    super(`${relative_path} is damaged. A copy is at ${copy_path}.`);
    this.name = "DamagedFileError";
    this.is_partial = is_partial;
  }
}

export type StorageAction = "read" | "save";

export interface StorageProblemNotice {
  failed(action: StorageAction, vault_id: string, error: unknown): void;
  recovered(action: StorageAction, vault_id: string): void;
}
