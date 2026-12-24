import type { NoteWorkspace } from "./note_workspace_harness";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { VaultFsEvent } from "$lib/features/watcher";
import { vi } from "vitest";

type Move = { from: string; to: string };

// The Linux watcher reports one rename with this list. The test
// a_rename_reports_the_old_path_two_times_and_the_new_path_two_times in
// src-tauri/src/features/watcher/service.rs reads it from the real watcher.
function rename_events(vault_id: string, { from, to }: Move): VaultFsEvent[] {
  const removed = { type: "note_removed", vault_id, note_path: from } as const;
  const added = {
    type: "note_added",
    vault_id,
    note_path: to,
    mtime_ms: 1,
  } as const;
  return [removed, removed, added, added];
}

export async function connect_watcher(ws: NoteWorkspace) {
  const vault = ws.stores.vault.vault;
  if (!vault) throw new Error("no vault");
  let deliver: ((event: VaultFsEvent) => void) | null = null;
  ws.ports.watcher.subscribe_fs_events = (callback) => {
    deliver = callback;
    return () => undefined;
  };
  // The harness gives a vault to a context that already runs, so a restart of
  // the reactor is the way to connect the port.
  ws.stores.vault.clear();
  await ws.settle();
  ws.stores.vault.set_vault(vault);
  await vi.waitFor(() => {
    if (!deliver) throw new Error("the watcher has no subscriber");
  });

  const emit = (events: VaultFsEvent[]) => {
    for (const event of events) deliver?.(event);
  };
  const report_delete = (path: string) => {
    emit([
      {
        type: "note_removed",
        vault_id: vault.id,
        note_path: as_note_path(path),
      },
    ]);
  };
  const report_rename = (move: Move) => {
    emit(rename_events(vault.id, move));
  };

  const notes = ws.ports.notes;
  const deleted = new Set<string>();
  const is_taken = async (from: string, to: string) =>
    !deleted.has(to) &&
    from.toLowerCase() !== to.toLowerCase() &&
    (await notes.list_notes(vault.id)).some((note) => note.path === to);
  notes.delete_note = (_vault_id, path) => {
    deleted.add(path);
    report_delete(path);
    report_delete(path);
    return Promise.resolve({ trash_id: `trash:${path}` });
  };
  notes.rename_note = async (vault_id, from, to) => {
    if (await is_taken(from, to)) throw new Error("note already exists");
    const { markdown } = await notes.read_note(vault_id, from);
    deleted.add(from);
    deleted.delete(to);
    await notes.write_note(vault_id, to, as_markdown_text(markdown));
    report_rename({ from, to });
  };
  const move_files = notes.move_items.bind(notes);
  notes.move_items = async (vault_id, items, target, on_conflict) => {
    const results = await move_files(vault_id, items, target, on_conflict);
    for (const [index, result] of results.entries()) {
      if (!result.success || items[index]?.is_folder) continue;
      report_rename({ from: result.path, to: result.new_path });
    }
    return results;
  };

  // What the tools of an agent do (with_announced_move in
  // src-tauri/src/features/mcp/shared_ops.rs): the files move in Rust, with no
  // call of a port, and the watcher reports it between the two move events.
  const agent_moves = async (
    { from, to }: Move,
    { is_folder = false, fails = false, vault_id = vault.id as string } = {},
  ) => {
    emit([{ type: "move_started", vault_id, path: from }]);
    if (!fails) {
      const moved = (await notes.list_notes(vault.id))
        .map((note) => note.path as string)
        .filter((path) => path === from || path.startsWith(`${from}/`));
      for (const path of moved) {
        const { markdown } = await notes.read_note(
          vault.id,
          as_note_path(path),
        );
        const new_path = `${to}${path.slice(from.length)}`;
        deleted.add(path);
        deleted.delete(new_path);
        await notes.write_note(
          vault.id,
          as_note_path(new_path),
          as_markdown_text(markdown),
        );
        emit(rename_events(vault_id, { from: path, to: new_path }));
      }
    }
    emit([
      {
        type: "move_ended",
        vault_id,
        path: from,
        new_path: fails ? null : to,
        is_folder,
      },
    ]);
    // The watcher runs in its own thread, so its last event can come later.
    if (!fails && !is_folder) report_delete(from);
  };

  return {
    agent_moves,
    report_rename,
    report_delete,
    async report_new_note(path: string, markdown: string) {
      const note_path = as_note_path(path);
      await notes.write_note(vault.id, note_path, as_markdown_text(markdown));
      emit([
        { type: "note_added", vault_id: vault.id, note_path, mtime_ms: 2 },
      ]);
    },
  };
}
