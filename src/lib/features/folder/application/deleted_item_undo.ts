import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { clear_folder_filetree_state } from "$lib/features/folder/application/filetree_action_helpers";
import {
  follow_moved_proposals,
  lose_deleted_notes,
} from "$lib/features/assistant";
import type { DeletedItem, TrashDeleteResult } from "$lib/features/note";
import {
  open_active_tab_note,
  save_dirty_tab,
  tab_file_path,
} from "$lib/features/tab";
import type { ClosedTabsSnapshot, Tab } from "$lib/features/tab";
import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import type { MoveItemResult } from "$lib/shared/types/filetree";
import { as_note_path } from "$lib/shared/types/ids";
import {
  is_path_same_or_descendant,
  normalize_path_key,
  note_name_from_path,
  parent_folder_path,
  rebase_path,
} from "$lib/shared/utils/path";

const UNDO_TOAST_DURATION_MS = 10_000;

type DeleteTarget = {
  path: string;
  label: string;
};

function announce_deleted_item(
  input: ActionRegistrationInput,
  item: DeletedItem,
  message: string,
) {
  input.stores.notes.push_deleted_item(item);
  toast(message, {
    duration: UNDO_TOAST_DURATION_MS,
    action: {
      label: "Undo",
      onClick: () => {
        void input.registry.execute(ACTION_IDS.note_undo_delete, item.trash_id);
      },
    },
  });
}

type BufferWrite = () => Promise<string | null>;

function is_under(note_path: string, path: string): boolean {
  return is_path_same_or_descendant(
    normalize_path_key(note_path),
    normalize_path_key(path),
  );
}

function write_tab_buffer(
  input: ActionRegistrationInput,
  tab: Tab,
): BufferWrite {
  return async () => {
    const result = await save_dirty_tab(input, tab.id, { raw: true });
    return result === "saved" ? null : `${tab.title}: ${result}`;
  };
}

function write_editor_buffer(
  input: ActionRegistrationInput,
  pane: "primary" | "secondary",
  note_path: string,
): BufferWrite {
  const { note } = input.services;
  return async () => {
    const result = await note.save_note(null, true, pane, { raw: true });
    if (result.status === "saved") return null;
    return `${note_path}: ${result.status === "failed" ? result.error : result.status}`;
  };
}

// Trash moves the on-disk file, so unsaved buffers are written first or Undo
// would restore a version without them. The two editor buffers are not synced,
// so both are written and the focused pane goes last: its buffer is what Undo
// restores. A note shown in the secondary editor is written from that editor,
// never from the tab cache it was mounted from.
function plan_buffer_writes(
  input: ActionRegistrationInput,
  path: string,
): BufferWrite[] {
  const { stores, services } = input;
  const primary = stores.editor.open_note;
  const secondary = services.note.secondary_open_note();
  const primary_path =
    primary && is_under(primary.meta.path, path) ? primary.meta.path : null;
  const secondary_path =
    secondary && is_under(secondary.meta.path, path)
      ? secondary.meta.path
      : null;
  const is_editor_tab = (tab: Tab) =>
    tab.kind === "note" &&
    (tab.note_path === primary_path || tab.note_path === secondary_path);

  const dirty = stores.tab.dirty_tabs_under_path(path);
  const background = dirty
    .filter((tab) => !is_editor_tab(tab))
    .map((tab) => write_tab_buffer(input, tab));
  const primary_writes =
    primary_path && primary?.is_dirty
      ? [write_editor_buffer(input, "primary", primary_path)]
      : [];
  const secondary_writes =
    secondary_path && secondary?.is_dirty
      ? [write_editor_buffer(input, "secondary", secondary_path)]
      : [];
  const editor_writes =
    stores.tab.active_pane === "secondary"
      ? [...primary_writes, ...secondary_writes]
      : [...secondary_writes, ...primary_writes];
  return [...background, ...editor_writes];
}

export async function flush_dirty_buffers_under(
  input: ActionRegistrationInput,
  path: string,
): Promise<string | null> {
  for (const write of plan_buffer_writes(input, path)) {
    const failure = await write();
    if (failure) return failure;
  }
  return null;
}

export async function delete_with_undo(
  input: ActionRegistrationInput,
  target: DeleteTarget,
  run_delete: () => Promise<TrashDeleteResult>,
): Promise<boolean> {
  const { stores } = input;
  const flush_failure = await flush_dirty_buffers_under(input, target.path);
  if (flush_failure) {
    toast_error(`Couldn't delete ${target.label}`, flush_failure, {
      description:
        "Its unsaved changes could not be saved. Nothing was deleted.",
    });
    return false;
  }
  const closed_tabs = stores.tab.close_tabs_under_path(target.path);
  const proposal_ids = stores.assistant_proposals.ids_under(target.path);

  const result = await run_delete();
  if (result.status !== "deleted") {
    if (closed_tabs) {
      stores.tab.restore_closed_tabs(closed_tabs);
    }
    if (result.status === "failed") {
      toast_error(`Couldn't delete ${target.label}`, result.error);
    }
    return false;
  }

  lose_deleted_notes(stores.assistant_proposals, proposal_ids);
  clear_folder_filetree_state(input, parent_folder_path(target.path));
  if (closed_tabs) {
    await open_active_tab_note(input);
  }
  announce_deleted_item(
    input,
    {
      ...target,
      trash_id: result.trash_id,
      removed: result.removed,
      closed_tabs,
      proposal_ids,
    },
    `Deleted ${target.label}`,
  );
  return true;
}

type ReplaceTarget = Omit<DeletedItem, "trash_id">;

// The targets leave the editors before the move: afterwards the moved notes
// have the same paths, so a target that is still open would save over them.
export async function close_replace_targets(
  input: ActionRegistrationInput,
  paths: string[],
): Promise<ReplaceTarget[]> {
  const targets = paths.map((path) => ({
    path,
    label: note_name_from_path(path),
    removed: input.stores.notes.capture_subtree(path),
    closed_tabs: input.stores.tab.close_tabs_under_path(path),
    proposal_ids: input.stores.assistant_proposals.ids_under(path),
  }));
  if (targets.some((target) => target.closed_tabs)) {
    await open_active_tab_note(input);
  }
  return targets;
}

function reopen_tab(input: ActionRegistrationInput, tab: Tab) {
  const { tab: tab_store } = input.stores;
  if (tab.kind === "note") {
    tab_store.open_tab(tab.note_path, tab.title, tab.pane);
  } else if (tab.kind === "document") {
    tab_store.open_document_tab(tab.file_path, tab.title, tab.file_type);
  }
  if (tab.is_pinned) tab_store.pin_tab(tab.id);
}

function reopen_closed_tabs(
  input: ActionRegistrationInput,
  snapshot: ClosedTabsSnapshot,
) {
  const { tab: tab_store } = input.stores;
  const focused_id = tab_store.focused_tab?.id;
  const closed = snapshot.tabs.filter(
    (tab) => !snapshot.remaining_tab_ids.includes(tab.id),
  );
  for (const tab of closed) reopen_tab(input, tab);
  const was_active = closed.some((tab) => tab.id === snapshot.active_tab_id);
  const active_id = was_active ? snapshot.active_tab_id : focused_id;
  if (active_id) tab_store.activate_tab(active_id);
}

function repath_tabs(
  input: ActionRegistrationInput,
  tabs: Tab[],
  moves: Pick<MoveItemResult, "path" | "new_path">[],
) {
  for (const tab of tabs) {
    const path = tab_file_path(tab);
    if (!path) continue;
    const move = moves.find((entry) =>
      is_path_same_or_descendant(path, entry.path),
    );
    if (!move) continue;
    input.stores.tab.update_tab_path(
      as_note_path(path),
      as_note_path(rebase_path(path, move.path, move.new_path)),
    );
  }
}

export async function settle_replace_targets(
  input: ActionRegistrationInput,
  targets: ReplaceTarget[],
  results: MoveItemResult[],
) {
  const trash_ids = new Map(
    results.flatMap((result) =>
      result.replaced_trash_id
        ? [
            [
              normalize_path_key(result.new_path),
              result.replaced_trash_id,
            ] as const,
          ]
        : [],
    ),
  );
  const moved = results.filter((result) => result.success);
  for (const target of targets.toReversed()) {
    const { closed_tabs } = target;
    if (!closed_tabs || trash_ids.has(normalize_path_key(target.path))) {
      continue;
    }
    if (!input.stores.tab.restore_closed_tabs(closed_tabs)) {
      reopen_closed_tabs(input, closed_tabs);
    }
    // A refused target folder can hold a note that the same move took out of it.
    repath_tabs(input, closed_tabs.tabs, moved);
  }
  if (targets.some((target) => target.closed_tabs)) {
    await open_active_tab_note(input);
  }
  for (const target of targets) {
    const trash_id = trash_ids.get(normalize_path_key(target.path));
    if (!trash_id) continue;
    announce_deleted_item(
      input,
      { ...target, trash_id },
      `Moved the replaced ${target.label} to the trash`,
    );
  }
}

function announce_restored_item(item: DeletedItem, restored_path: string) {
  if (restored_path === item.path) {
    toast.success(`Restored ${item.label}`);
    return;
  }
  toast.success(
    `Restored as ${note_name_from_path(restored_path)} because ${note_name_from_path(item.path)} already exists`,
  );
}

// A failed restore leaves the entry in the trash until the purge but drops it
// from the undo stack, so the next undo reaches the previous delete.
export async function undo_deleted_item(
  input: ActionRegistrationInput,
  trash_id?: string,
) {
  const { stores, services } = input;
  const item = stores.notes.take_deleted_item(trash_id);
  if (!item) {
    return;
  }

  const vault_id = stores.vault.vault?.id;
  const result = await services.note.restore_deleted_item(item);
  if (result.status === "skipped") {
    return;
  }
  if (result.status === "failed") {
    toast_error(`Couldn't restore ${item.label}`, result.error);
    return;
  }

  follow_moved_proposals(
    input,
    vault_id,
    [{ from: item.path, to: result.path }],
    item.proposal_ids ?? [],
  );
  clear_folder_filetree_state(input, parent_folder_path(result.path));
  if (item.closed_tabs && stores.tab.restore_closed_tabs(item.closed_tabs)) {
    repath_tabs(input, item.closed_tabs.tabs, [
      { path: item.path, new_path: result.path },
    ]);
    await open_active_tab_note(input);
  }
  announce_restored_item(item, result.path);
}
