import type { NoteWorkspace } from "./note_workspace_harness";
import type { NotesPort } from "$lib/features/note";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";

type Stored = { markdown: string; mtime_ms: number };

// The write guard, its error texts and the move of the file are those of
// save_and_queue and rename_note in src-tauri/src/features/notes/service.rs.
export function guard_note_disk(
  ws: NoteWorkspace,
  files: Record<string, string>,
) {
  const notes = ws.ports.notes;
  const disk = new Map<string, Stored>();
  let clock = 1_000;
  const put = (path: string, markdown: string) => {
    clock += 1;
    disk.set(path, { markdown, mtime_ms: clock });
    return clock;
  };
  for (const [path, markdown] of Object.entries(files)) put(path, markdown);

  const write: NotesPort["write_note"] = async (
    _vault_id,
    path,
    markdown,
    expected_mtime_ms,
  ) => {
    await Promise.resolve();
    if (expected_mtime_ms !== undefined) {
      const stored = disk.get(path);
      if (!stored) throw new Error("conflict:file_missing");
      if (stored.mtime_ms !== expected_mtime_ms) {
        throw new Error("conflict:mtime_mismatch");
      }
    }
    return put(path, markdown);
  };
  const move = (from: string, to: string) => {
    const stored = disk.get(from);
    if (!stored) throw new Error(`Note not found: ${from}`);
    disk.delete(from);
    disk.set(to, stored);
  };

  notes.read_note = async (_vault_id, path) => {
    await Promise.resolve();
    const stored = disk.get(path);
    if (!stored) throw new Error(`Note not found: ${path}`);
    const name = (path.split("/").pop() ?? path).replace(/\.md$/, "");
    return {
      markdown: as_markdown_text(stored.markdown),
      meta: {
        id: as_note_path(path),
        path: as_note_path(path),
        name,
        title: name,
        blurb: "",
        mtime_ms: stored.mtime_ms,
        ctime_ms: 0,
        size_bytes: stored.markdown.length,
        file_type: null,
      },
    };
  };
  notes.write_note = write;
  notes.write_and_index_note = async (
    vault_id,
    path,
    markdown,
    expected_mtime_ms,
  ) => ({
    new_mtime: await write(vault_id, path, markdown, expected_mtime_ms),
    blurb: "",
  });
  notes.rename_note = async (_vault_id, from, to) => {
    await Promise.resolve();
    move(from, to);
  };
  notes.rename_folder = async (_vault_id, from, to) => {
    await Promise.resolve();
    for (const path of [...disk.keys()]) {
      if (path.startsWith(`${from}/`)) {
        move(path, `${to}${path.slice(from.length)}`);
      }
    }
  };
  notes.move_items = async (_vault_id, items, target_folder) => {
    await Promise.resolve();
    return items.map(({ path }) => {
      const new_path = `${target_folder}/${path.split("/").pop() ?? path}`;
      move(path, new_path);
      return {
        path,
        new_path,
        success: true,
        error: null,
        target_exists: false,
        replaced_trash_id: null,
      };
    });
  };

  return {
    text: (path: string) => disk.get(path)?.markdown ?? null,
    paths: () => [...disk.keys()].sort(),
    write_from_outside: put,
    remove_from_outside: (path: string) => disk.delete(path),
  };
}

export function deferred() {
  let release = () => {};
  const released = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { release, released };
}
