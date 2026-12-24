type Invoke = (cmd: string, args: Record<string, unknown>) => unknown;

// The rejection texts are the ones that notes/service.rs gives over IPC: plain
// strings, not Error objects.
export const MISSING_FILE = "No such file or directory (os error 2)";
const NOT_TEXT = "the file is not text";
export const READ_LIMIT_BYTES = 5 * 1024 * 1024;

function reject(reason: string): Promise<never> {
  return Promise.reject(reason as unknown as Error);
}

export function create_fake_vault_files() {
  const files = new Map<string, string>();
  const read_errors = new Map<string, string>();
  const write_errors = new Map<string, string>();
  const held_writes: Array<() => void> = [];
  let hold_next = 0;
  let root_is_absent = false;
  let create_only_error: string | null = null;

  function read(path: string, force: boolean): Promise<string> {
    const failure = read_errors.get(path);
    if (failure) return reject(failure);
    if (root_is_absent) return reject(MISSING_FILE);
    const content = files.get(path);
    if (content === undefined) {
      return reject(MISSING_FILE);
    }
    if (!force && content.length > READ_LIMIT_BYTES) {
      return reject(`file_too_large:${String(content.length)}`);
    }
    if (content.includes("\0")) {
      return reject(`cannot read "/vault/${path}" as text: ${NOT_TEXT}`);
    }
    return Promise.resolve(content);
  }

  async function write(
    path: string,
    content: string,
    create_only: boolean,
  ): Promise<void> {
    if (hold_next > 0) {
      hold_next -= 1;
      await new Promise<void>((resolve) => held_writes.push(resolve));
    }
    for (const [prefix, failure] of write_errors) {
      if (path.startsWith(prefix)) return reject(failure);
    }
    if (root_is_absent) return reject(MISSING_FILE);
    if (create_only && create_only_error) return reject(create_only_error);
    if (create_only && files.has(path)) {
      return reject("File exists (os error 17)");
    }
    files.set(path, content);
  }

  async function copy(path: string, copy_path: string): Promise<void> {
    const content = files.get(path);
    if (content === undefined) return reject(MISSING_FILE);
    await write(copy_path, content, true);
  }

  const invoke: Invoke = (cmd, args) => {
    const path = args.relativePath as string;
    switch (cmd) {
      case "read_vault_file":
        return read(path, args.force === true);
      case "write_vault_file":
        return write(path, args.content as string, args.createOnly === true);
      case "copy_vault_file_aside":
        return copy(path, args.copyPath as string);
      case "delete_vault_file":
        return files.delete(path) ? Promise.resolve() : reject(MISSING_FILE);
      default:
        return Promise.reject(new Error(`unexpected command: ${cmd}`));
    }
  };

  return {
    files,
    read_errors,
    write_errors,
    invoke,
    set_root_absent: (is_absent: boolean) => {
      root_is_absent = is_absent;
    },
    set_create_only_error: (reason: string) => {
      create_only_error = reason;
    },
    hold_next_write: () => {
      hold_next += 1;
    },
    release_writes: () => {
      for (const release of held_writes.splice(0)) release();
    },
    copies_of: (path: string) =>
      [...files.keys()].filter((key) => key.startsWith(`${path}.corrupt-`)),
  };
}

export async function settle_io(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}
