import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { clear_folder_filetree_state } from "$lib/features/folder/application/filetree_action_helpers";
import {
  follow_moved_paths,
  live_proposals_under,
  lose_deleted_notes,
} from "$lib/features/assistant";
import type {
  DeletedItem,
  FileTrashResult,
  TrashDeleteResult,
  TrashListEntry,
} from "$lib/features/note";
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
} from "$lib/shared/utils/path";

const UNDO_TOAST_DURATION_MS = 10_000;
const SAVED_VIEWS_FOLDER = ".carbide/bases/";
const SAVED_QUERY_EXTENSION = ".query";

type DeleteTarget = {
  path: string;
  label: string;
};

type Deletion = {
  target: DeleteTarget;
  run_delete: () => Promise<TrashDeleteResult>;
};

function announce_deleted_item(
  input: ActionRegistrationInput,
  item: DeletedItem,
  message: string,
) {
  input.stores.notes.push_deleted_item(item);
  offer_undo(input, item, message);
}

function offer_undo(
  input: ActionRegistrationInput,
  item: DeletedItem,
  message: string,
) {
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
  return (await input.save_boards_under?.(path)) ?? null;
}

export async function delete_with_undo(
  input: ActionRegistrationInput,
  target: DeleteTarget,
  run_delete: () => Promise<TrashDeleteResult>,
): Promise<boolean> {
  const item = await move_to_trash(input, { target, run_delete });
  if (!item) return false;
  announce_deleted_item(input, item, `Deleted ${target.label}`);
  return true;
}

// An item that cannot be deleted shows its own message and stays. The others go
// to the trash, with one Undo for all of them.
export async function delete_batch_with_undo(
  input: ActionRegistrationInput,
  deletions: Deletion[],
): Promise<void> {
  const { notes, vault } = input.stores;
  const vault_id = vault.vault?.id;
  const batch_id = crypto.randomUUID();
  const items: DeletedItem[] = [];
  for (const deletion of deletions) {
    if (vault.vault?.id !== vault_id) return;
    const item = await move_to_trash(input, deletion);
    if (vault.vault?.id !== vault_id) return;
    if (!item) continue;
    items.push(item);
    notes.push_deleted_item({ ...item, batch_id });
  }
  const last = items.at(-1);
  if (!last) return;
  offer_undo(
    input,
    last,
    items.length === 1
      ? `Deleted ${last.label}`
      : `Deleted ${String(items.length)} items`,
  );
}

async function move_to_trash(
  input: ActionRegistrationInput,
  { target, run_delete }: Deletion,
): Promise<DeletedItem | null> {
  const { stores } = input;
  const flush_failure = await flush_dirty_buffers_under(input, target.path);
  if (flush_failure) {
    toast_error(`Couldn't delete ${target.label}`, flush_failure, {
      description:
        "Its unsaved changes could not be saved. It was not deleted.",
    });
    return null;
  }
  const closed_tabs = stores.tab.close_tabs_under_path(target.path);
  const proposal_ids = live_proposals_under(
    stores.assistant_proposals,
    target.path,
  );
  const chat_ids = input.chats_scoped_to?.(target.path) ?? [];

  const result = await run_delete();
  if (result.status !== "deleted") {
    if (closed_tabs) {
      stores.tab.restore_closed_tabs(closed_tabs);
    }
    if (result.status === "failed") {
      toast_error(`Couldn't delete ${target.label}`, result.error);
    }
    return null;
  }

  lose_deleted_notes(stores.assistant_proposals, proposal_ids);
  clear_folder_filetree_state(input, parent_folder_path(target.path));
  if (closed_tabs) {
    await open_active_tab_note(input);
  }
  return {
    ...target,
    trash_id: result.trash_id,
    removed: result.removed,
    closed_tabs,
    proposal_ids,
    chat_ids,
  };
}

// A saved view or a saved query: a file with its own list, not a row of the
// notes store.
export async function delete_saved_file_with_undo(
  input: ActionRegistrationInput,
  target: DeleteTarget,
  run_delete: () => Promise<FileTrashResult>,
): Promise<boolean> {
  const removed = input.stores.notes.capture_subtree(target.path);
  return delete_with_undo(input, target, async () => {
    const result = await run_delete();
    return result.status === "deleted" ? { ...result, removed } : result;
  });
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
    proposal_ids: live_proposals_under(input.stores.assistant_proposals, path),
    chat_ids: input.chats_scoped_to?.(path) ?? [],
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
    const move = moves.find((entry) => is_under(path, entry.path));
    if (!move) continue;
    input.stores.tab.update_tab_path(
      as_note_path(path),
      as_note_path(`${move.new_path}${path.slice(move.path.length)}`),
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
  const { notes, vault } = input.stores;
  const vault_id = vault.vault?.id;
  const batch = notes.take_deleted_batch(trash_id);
  const [only] = batch;
  if (only && batch.length === 1) {
    await restore_and_announce(input, only);
    return;
  }

  let restored = 0;
  let renamed = 0;
  // A snapshot of closed tabs fits only the tabs that its own delete left.
  for (const item of batch.toReversed()) {
    if (vault.vault?.id !== vault_id) return;
    const restored_path = await restore_item(input, item);
    if (restored_path === null) continue;
    restored += 1;
    if (restored_path !== item.path) renamed += 1;
  }
  if (restored === 0) return;
  toast.success(
    renamed === 0
      ? `Restored ${String(restored)} items`
      : `Restored ${String(restored)} items, ${String(renamed)} with a new name`,
  );
}

async function restore_and_announce(
  input: ActionRegistrationInput,
  item: DeletedItem,
): Promise<void> {
  const restored_path = await restore_item(input, item);
  if (restored_path !== null) announce_restored_item(item, restored_path);
}

async function restore_item(
  input: ActionRegistrationInput,
  item: DeletedItem,
): Promise<string | null> {
  const { stores, services } = input;
  const vault_id = stores.vault.vault?.id;
  const result = await services.note.restore_deleted_item(item);
  if (result.status === "skipped") {
    return null;
  }
  if (result.status === "failed") {
    toast_error(`Couldn't restore ${item.label}`, result.error);
    return null;
  }

  follow_moved_paths(input, vault_id, [{ from: item.path, to: result.path }], {
    proposal_ids: item.proposal_ids ?? [],
    chat_ids: item.chat_ids ?? [],
  });
  clear_folder_filetree_state(input, parent_folder_path(result.path));
  if (item.closed_tabs && stores.tab.restore_closed_tabs(item.closed_tabs)) {
    repath_tabs(input, item.closed_tabs.tabs, [
      { path: item.path, new_path: result.path },
    ]);
    await open_active_tab_note(input);
  }
  await list_saved_files_again(input, result.path);
  return result.path;
}

async function list_saved_files_again(
  { registry }: ActionRegistrationInput,
  restored_path: string,
) {
  if (restored_path.startsWith(SAVED_VIEWS_FOLDER)) {
    await registry.execute(ACTION_IDS.bases_list_views);
  } else if (restored_path.endsWith(SAVED_QUERY_EXTENSION)) {
    await registry.execute(ACTION_IDS.query_list_saved);
  }
}

// The Undo entries end with the session, the trash on disk does not. An entry
// that Undo still knows also brings back its tabs and its star.
export async function restore_trashed_entry(
  input: ActionRegistrationInput,
  entry: TrashListEntry,
) {
  const path = entry.original_path;
  const item = input.stores.notes.take_deleted_item(entry.trash_id) ?? {
    trash_id: entry.trash_id,
    path,
    label: note_name_from_path(path),
    removed: { notes: [], files: [], folder_paths: [], starred_paths: [] },
    closed_tabs: null,
  };
  await restore_and_announce(input, item);
}
