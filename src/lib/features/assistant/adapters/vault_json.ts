import { invoke } from "@tauri-apps/api/core";
import { error_message } from "$lib/shared/utils/error_message";
import { DamagedFileError } from "$lib/features/assistant/types/storage_problem";

// read_vault_file passes the OS text through: 2 is a missing file, and 3 is a
// missing folder on Windows.
const NOT_FOUND = /\(os error [23]\)/;

// read_text_file in src-tauri shared/io_utils.rs ends its refusal with this text.
const NOT_TEXT = /the file is not text$/;

type ShapeCheck<T> = (value: unknown) => value is T;

class InvalidContentError extends Error {
  constructor(relative_path: string) {
    super(`${relative_path}: the content is not valid`);
  }
}

function parse<T>(content: string, is_valid: ShapeCheck<T>): T | null {
  try {
    const value: unknown = JSON.parse(content);
    return is_valid(value) ? value : null;
  } catch {
    return null;
  }
}

// Null means that the file does not exist. Each other failure throws, because
// a caller that takes it for an empty file writes over the content.
export async function read_json<T>(
  vault_id: string,
  relative_path: string,
  is_valid: ShapeCheck<T>,
): Promise<T | null> {
  let content: string;
  try {
    content = await invoke<string>("read_vault_file", {
      vaultId: vault_id,
      relativePath: relative_path,
      force: true,
    });
  } catch (err) {
    const reason = error_message(err);
    if (NOT_FOUND.test(reason)) return null;
    if (NOT_TEXT.test(reason)) throw new InvalidContentError(relative_path);
    throw new Error(`${relative_path}: ${reason}`);
  }
  const value = parse(content, is_valid);
  if (value === null) throw new InvalidContentError(relative_path);
  return value;
}

// For a file that the app rewrites as a whole. Damaged content is copied to a
// new name before `empty` replaces it, and DamagedFileError names the copy; the
// next read is then valid. If the copy fails, the file stays as it is.
export async function read_json_or_set_aside<T>(
  vault_id: string,
  relative_path: string,
  is_valid: ShapeCheck<T>,
  empty: T,
): Promise<T | null> {
  try {
    return await read_json(vault_id, relative_path, is_valid);
  } catch (err) {
    if (!(err instanceof InvalidContentError)) throw err;
    const copy_path = await copy_aside(vault_id, relative_path);
    await write_text(vault_id, relative_path, to_json(empty));
    throw new DamagedFileError(relative_path, copy_path);
  }
}

// Copies the bytes, because damaged content is not always text.
export async function copy_aside(
  vault_id: string,
  relative_path: string,
): Promise<string> {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const copy_path = `${relative_path}.corrupt-${stamp}`;
  try {
    await invoke("copy_vault_file_aside", {
      vaultId: vault_id,
      relativePath: relative_path,
      copyPath: copy_path,
    });
  } catch (err) {
    throw new Error(
      `${relative_path} is damaged and could not be copied: ${error_message(err)}`,
    );
  }
  return copy_path;
}

export function to_json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

export async function write_text(
  vault_id: string,
  relative_path: string,
  content: string,
  { create_only = false }: { create_only?: boolean } = {},
): Promise<void> {
  await invoke("write_vault_file", {
    vaultId: vault_id,
    relativePath: relative_path,
    content,
    ...(create_only && { createOnly: true }),
  });
}

export type VaultQueue = <T>(
  vault_id: string,
  task: () => Promise<T>,
) => Promise<T>;

// Runs the tasks of one vault one at a time, in call order.
export function create_vault_queue(): VaultQueue {
  const tails = new Map<string, Promise<unknown>>();
  return (vault_id, task) => {
    const run = (tails.get(vault_id) ?? Promise.resolve()).then(task);
    tails.set(
      vault_id,
      run.catch(() => undefined),
    );
    return run;
  };
}
