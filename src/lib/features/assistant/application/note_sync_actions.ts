import type { ActionRegistrationInput } from "$lib/app";
import {
  resolve_agent_note_sync,
  type RestoredNote,
} from "$lib/features/assistant/domain/agent_note_sync";
import { close_removed_note } from "$lib/features/tab";
import { as_note_path, type NotePath } from "$lib/shared/types/ids";
import { paths_equal_ignore_case } from "$lib/shared/utils/path";

export type NoteSyncInput = Pick<
  ActionRegistrationInput,
  "stores" | "services"
>;

// Mutating tools include delete_note and rename_note, so a "changed" path may
// no longer exist. Disk is the only reliable witness — the tool name does not
// say which of its paths survived — so reopen and clean up on not_found the
// same way the watcher's note_removed branch does.
async function reload_open_note(input: NoteSyncInput, note_path: NotePath) {
  const { stores, services } = input;
  stores.tab.invalidate_cache_by_path(note_path);
  services.editor.close_buffer(note_path);
  const result = await services.note.open_note(note_path, false, {
    force_reload: true,
    cleanup_if_missing: true,
  });
  if (result.status === "not_found") {
    await close_removed_note(input, note_path);
  }
}

function find_background_tab(input: NoteSyncInput, note_path: NotePath) {
  const tab = input.stores.tab.find_tab_by_path(note_path);
  if (!tab || tab.id === input.stores.tab.active_tab_id) return null;
  return { id: tab.id, is_dirty: tab.is_dirty };
}

// The second pane edits a buffer of its own, and the cached copy of its tab is
// older than that.
function cached_unsaved_note(
  { stores, services }: NoteSyncInput,
  note_path: NotePath,
  tab: { id: string; is_dirty: boolean } | null,
) {
  if (!tab?.is_dirty) return null;
  const secondary = services.note.secondary_open_note();
  if (secondary && paths_equal_ignore_case(secondary.meta.path, note_path)) {
    return null;
  }
  return stores.tab.get_cached_note(tab.id);
}

// The written bytes are not threaded through this call, so disk is asked
// directly, and only for a note whose decision the answer changes: the open one,
// and one with unsaved text that the turn put back. The read costs one IPC round
// trip against a conflict card the user would have to dismiss by hand.
async function read_disk_state(
  input: NoteSyncInput,
  note_path: NotePath,
): Promise<{ markdown: string; mtime_ms: number | null } | null> {
  const vault_id = input.stores.vault.active_vault_id;
  if (!vault_id) return null;
  try {
    const doc = await input.services.note.read_note(vault_id, note_path);
    return { markdown: String(doc.markdown), mtime_ms: doc.meta.mtime_ms };
  } catch {
    return null;
  }
}

// Every producer that writes a note behind the editor's back — the agent
// runner's tool calls and the proposal review centre's accept — closes the
// loop here, on one policy. A second policy would let the two paths disagree
// about the dirty-buffer case, which is the one that loses work.
//
// Two proposals in one batch can name the same note, so the set collapses the
// repeat to a single round trip — duplicate work, not wrong work — and keeps
// first-seen order.
export async function sync_changed_notes(
  input: NoteSyncInput,
  paths: string[],
  restored_notes: readonly RestoredNote[] = [],
): Promise<void> {
  const { stores, services } = input;
  for (const path of new Set(paths)) {
    const note_path = as_note_path(path);
    const open_note = stores.editor.open_note;
    const is_open =
      open_note !== null &&
      paths_equal_ignore_case(path, String(open_note.meta.path));
    const restored = restored_notes.find((note) =>
      paths_equal_ignore_case(note.note_path, path),
    );
    const tab = find_background_tab(input, note_path);
    const cached =
      restored && !is_open ? cached_unsaved_note(input, note_path, tab) : null;
    const disk =
      is_open || cached ? await read_disk_state(input, note_path) : null;
    const started_from_disk = (loaded_ms: number) =>
      restored !== undefined &&
      disk?.markdown === restored.content &&
      loaded_ms < restored.first_write_ms;

    const decision = resolve_agent_note_sync(
      path,
      open_note && {
        path: open_note.meta.path,
        is_dirty: open_note.is_dirty,
        matches_disk: disk !== null && disk.markdown === open_note.markdown,
        started_from_disk: started_from_disk(open_note.meta.mtime_ms),
      },
      tab && {
        is_dirty: tab.is_dirty,
        started_from_disk:
          cached !== null && started_from_disk(cached.meta.mtime_ms),
      },
    );

    switch (decision) {
      case "reload":
        await reload_open_note(input, note_path);
        break;
      case "mark_saved":
        if (open_note) {
          stores.editor.mark_clean(
            open_note.meta.id,
            disk?.mtime_ms ?? undefined,
          );
        }
        break;
      case "mark_conflict":
        services.tab.mark_conflict(note_path);
        break;
      case "keep_unsaved_text": {
        const mtime_ms = disk?.mtime_ms ?? 0;
        if (is_open) {
          stores.editor.update_mtime(open_note.meta.id, mtime_ms);
        } else if (tab && cached) {
          stores.tab.set_cached_note(tab.id, {
            ...cached,
            meta: { ...cached.meta, mtime_ms },
          });
        }
        services.tab.clear_conflict(note_path);
        break;
      }
      case "invalidate_tab_cache":
        services.tab.invalidate_cache(note_path);
        break;
      case "ignore":
        if (is_open && disk?.mtime_ms) {
          stores.editor.update_mtime(open_note.meta.id, disk.mtime_ms);
        }
        break;
    }
  }
}
