import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { Pane, Tab, TabId } from "$lib/features/tab/types/tab";
import { is_draft_note_path, type NoteOpenResult } from "$lib/features/note";
import type { NotePath } from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import {
  note_name_from_path,
  parent_folder_path,
  paths_equal_ignore_case,
} from "$lib/shared/utils/path";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";
import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import { error_message } from "$lib/shared/utils/error_message";

type BatchCloseMode = "all" | "other" | "right";
type AppCloseMode = "quit" | "relaunch";
export type SaveDirtyTabResult = "saved" | "needs_path" | "failed" | "conflict";

// "failed" means the write threw; "conflict" means disk moved under a stale
// buffer and only the user can choose which side wins.
function is_mtime_conflict(error: unknown): boolean {
  return error_message(error).startsWith("conflict:");
}

function resolve_closed_tab_draft(
  stores: ActionRegistrationInput["stores"],
  tab_id: TabId,
): ActionRegistrationInput["stores"]["editor"]["open_note"] {
  const cached_note = stores.tab.get_cached_note(tab_id);
  const active_open_note =
    stores.tab.active_tab_id === tab_id ? stores.editor.open_note : null;
  const note = cached_note ?? active_open_note;
  if (!note || !is_draft_note_path(note.meta.path)) {
    return null;
  }
  return {
    ...note,
    is_dirty: true,
  };
}

function push_closed_tab_history(
  stores: ActionRegistrationInput["stores"],
  tab: Tab,
): void {
  if (tab.kind !== "note" && tab.kind !== "document") return;
  const snapshot = stores.tab.get_snapshot(tab.id);
  const base = {
    title: tab.title,
    pane: tab.pane,
    scroll_fraction: snapshot?.scroll_fraction ?? 0,
    cursor: snapshot?.cursor ?? null,
    draft_note: resolve_closed_tab_draft(stores, tab.id),
  };
  if (tab.kind === "note") {
    stores.tab.push_closed_history({
      ...base,
      kind: "note",
      note_path: tab.note_path,
    });
  } else {
    stores.tab.push_closed_history({
      ...base,
      kind: "document",
      file_path: tab.file_path,
      file_type: tab.file_type,
    });
  }
}

export function ensure_tab_capacity(input: ActionRegistrationInput): boolean {
  const { stores } = input;
  const max = stores.ui.editor_settings.max_open_tabs;
  if (stores.tab.tabs.length < max) return true;

  const victim = stores.tab.find_evictable_tab();
  if (!victim) {
    toast.error("All tabs have unsaved changes. Save or close a tab first.");
    return false;
  }

  push_closed_tab_history(stores, victim);
  stores.tab.close_tab(victim.id);
  close_unused_note_buffers(input, [victim]);
  return true;
}

export function try_open_tab(
  input: ActionRegistrationInput,
  note_path: NotePath,
  title: string,
  pane: Pane = "primary",
): Tab | null {
  const { stores } = input;
  const existing = stores.tab.find_tab_in_pane(pane, note_path);
  if (existing) {
    stores.tab.activate_tab(existing.id);
    return existing;
  }
  if (!ensure_tab_capacity(input)) return null;
  return stores.tab.open_tab(note_path, title, pane);
}

export async function capture_active_tab_snapshot(
  input: ActionRegistrationInput,
) {
  const { stores, services } = input;
  const active_id = stores.tab.active_tab_id;
  if (!active_id) return;

  services.editor.flush();

  stores.tab.set_snapshot(active_id, services.editor.get_position());

  const open_note = stores.editor.open_note;
  const active_tab = stores.tab.active_tab;
  const owns_open_note =
    active_tab?.kind === "note" &&
    open_note &&
    active_tab.note_path === open_note.meta.path;
  if (open_note && owns_open_note) {
    if (open_note.is_dirty && stores.ui.editor_settings.autosave_enabled) {
      await services.note.save_note(null, true, "primary");
    }
    const latest_note = stores.editor.open_note ?? open_note;
    if (latest_note.is_dirty) {
      stores.tab.set_cached_note(active_id, latest_note);
    } else {
      stores.tab.clear_cached_note(active_id);
    }
    stores.tab.set_dirty(active_id, latest_note.is_dirty);
  } else {
    services.note.keep_unsaved_open_note();
  }
}

function secondary_note_for(
  input: NoteOpenInput,
  tab: Tab,
): OpenNoteState | null {
  if (tab.kind !== "note" || tab.pane !== "secondary") return null;
  const open_note = input.services.note.secondary_open_note();
  if (!open_note || open_note.meta.path !== tab.note_path) return null;
  return open_note;
}

export async function capture_secondary_tab_note(
  input: ActionRegistrationInput,
) {
  const { stores, services } = input;
  const secondary = stores.tab.secondary_tab;
  if (!secondary) return;
  services.note.flush_secondary_note();
  const open_note = secondary_note_for(input, secondary);
  if (!open_note) return;

  if (open_note.is_dirty && stores.ui.editor_settings.autosave_enabled) {
    await services.note.save_note(null, true, "secondary");
  }
  const latest_note = services.note.secondary_open_note() ?? open_note;
  if (latest_note.is_dirty) {
    stores.tab.set_cached_note(secondary.id, latest_note);
  } else {
    stores.tab.clear_cached_note(secondary.id);
  }
  stores.tab.set_dirty(secondary.id, latest_note.is_dirty);
}

type NoteTab = Extract<Tab, { kind: "note" }>;
type NoteOpenInput = Pick<ActionRegistrationInput, "stores" | "services">;

type OpenNoteTabOptions = {
  cleanup_if_missing?: boolean;
  /** The caller scrolls to a place of its own, so the last position stays unused. */
  opens_at_place?: boolean;
};

/** Returns false when the file of the active tab could not be opened. */
export async function open_active_tab_note(
  input: NoteOpenInput,
): Promise<boolean> {
  const { stores, services } = input;
  const active_tab = stores.tab.active_tab;
  if (active_tab?.kind === "note" && is_note_shown(stores, active_tab)) {
    restore_hidden_position(input, active_tab);
    return true;
  }

  services.note.keep_unsaved_open_note();
  if (active_tab?.kind !== "note") {
    stores.editor.clear_open_note();
    stores.outline.clear();
    return true;
  }

  stores.ui.clear_selected_items();
  seed_from_side_pane(input, active_tab);
  if (show_unsaved_note(stores, active_tab)) {
    stores.ui.set_selected_folder_path(
      parent_folder_path(active_tab.note_path),
    );
    return true;
  }
  const result = await read_tab_note(input, active_tab);
  return result.status !== "failed";
}

/** For a note whose file is gone. */
export async function close_removed_note(
  input: NoteOpenInput,
  note_path: NotePath,
): Promise<void> {
  const { stores, services } = input;
  const shown = stores.editor.open_note?.meta.path;
  if (shown && paths_equal_ignore_case(shown, note_path)) {
    services.note.clear_open_note();
  }
  services.tab.remove_tab(note_path);
  if (stores.tab.active_tab) await open_active_tab_note(input);
}

/** Returns null when the note has no primary tab and no unsaved side text. */
export async function open_existing_note_tab(
  input: ActionRegistrationInput,
  note_path: NotePath,
  options: OpenNoteTabOptions = {},
): Promise<NoteOpenResult | null> {
  const { stores } = input;
  let tab = stores.tab.find_tab_in_pane("primary", note_path);
  if (!tab && !has_unsaved_side_text(stores, note_path)) return null;
  if (!tab || stores.tab.active_tab_id !== tab.id) {
    await capture_active_tab_snapshot(input);
  }
  tab = try_open_tab(input, note_path, note_name_from_path(note_path));
  if (tab?.kind !== "note") return { status: "skipped" };
  seed_from_side_pane(input, tab);
  if (is_note_shown(stores, tab)) restore_hidden_position(input, tab, options);
  else show_unsaved_note(stores, tab, options);
  return read_tab_note(input, tab, options);
}

function has_unsaved_side_text(
  stores: ActionRegistrationInput["stores"],
  note_path: NotePath,
): boolean {
  return stores.tab.find_tab_in_pane("secondary", note_path)?.is_dirty === true;
}

// A note can have its unsaved text only in the side pane. The primary tab then
// opens on that text, because the file has the older text.
function seed_from_side_pane(input: NoteOpenInput, tab: NoteTab): void {
  const { stores, services } = input;
  if (is_note_shown(stores, tab)) return;
  if (stores.tab.get_cached_note(tab.id)?.is_dirty) return;
  const side_tab = stores.tab.find_tab_in_pane("secondary", tab.note_path);
  if (!side_tab?.is_dirty) return;
  services.note.flush_secondary_note();
  const side_note =
    secondary_note_for(input, side_tab) ??
    stores.tab.get_cached_note(side_tab.id);
  if (!side_note?.is_dirty) return;
  stores.tab.set_cached_note(tab.id, { ...side_note });
  stores.tab.set_dirty(tab.id, true);
}

function is_note_shown(
  stores: ActionRegistrationInput["stores"],
  tab: NoteTab,
): boolean {
  return stores.editor.open_note?.meta.path === tab.note_path;
}

function restore_tab_position(
  stores: ActionRegistrationInput["stores"],
  tab: NoteTab,
  options: OpenNoteTabOptions,
): number | null {
  const snapshot = stores.tab.get_snapshot(tab.id);
  if (!snapshot || options.opens_at_place) return null;
  stores.editor.set_pending_cursor_restore({
    markdown_cursor_offset: snapshot.markdown_cursor_offset,
    source_cursor_offset: snapshot.cursor_offset,
    scroll_fraction: snapshot.scroll_fraction,
  });
  return snapshot.cursor_offset;
}

// Behind Settings the note stays open, but its editor is gone. The next editor
// starts at the top. The source editor keeps its own position in the store.
function restore_hidden_position(
  { stores, services }: NoteOpenInput,
  tab: NoteTab,
  options: OpenNoteTabOptions = {},
): void {
  const is_source_only =
    stores.editor.editor_mode === "source" && !stores.editor.split_view;
  if (is_source_only || services.editor.is_mounted()) return;
  restore_tab_position(stores, tab, options);
}

function show_unsaved_note(
  stores: ActionRegistrationInput["stores"],
  tab: NoteTab,
  options: OpenNoteTabOptions = {},
): boolean {
  const cached = stores.tab.get_cached_note(tab.id);
  if (!cached) return false;
  const cursor_offset = restore_tab_position(stores, tab, options);
  stores.editor.set_open_note(cached);
  if (cursor_offset !== null) stores.editor.set_cursor_offset(cursor_offset);
  return true;
}

// The note service reads no file for a note that the editor already shows. It
// then only stops a slower open of a different note, which would replace it.
async function read_tab_note(
  input: NoteOpenInput,
  tab: NoteTab,
  options: OpenNoteTabOptions = {},
): Promise<NoteOpenResult> {
  const { stores, services } = input;
  const cursor_offset = is_note_shown(stores, tab)
    ? null
    : restore_tab_position(stores, tab, options);
  const result = options.cleanup_if_missing
    ? await services.note.open_note(tab.note_path, false, {
        cleanup_if_missing: true,
      })
    : await services.note.open_note(tab.note_path, false);

  if (result.status === "failed") {
    toast_error(
      `Couldn't open ${note_name_from_path(tab.note_path)}`,
      result.error,
    );
  }
  if (result.status === "failed" || result.status === "not_found") {
    services.note.keep_unsaved_open_note();
    stores.editor.clear_open_note();
    stores.outline.clear();
  }
  if (result.status === "opened") {
    stores.ui.set_selected_folder_path(result.selected_folder_path);
    if (cursor_offset !== null) stores.editor.set_cursor_offset(cursor_offset);
  }
  return result;
}

export function reset_close_confirm(stores: ActionRegistrationInput["stores"]) {
  stores.ui.tab_close_confirm = {
    open: false,
    tab_id: null,
    tab_title: "",
    pending_dirty_tab_ids: [],
    close_mode: "single",
    keep_tab_id: null,
    apply_to_all: false,
    has_conflict: false,
  };
}

export function start_batch_close_confirm(
  stores: ActionRegistrationInput["stores"],
  dirty_tabs: Tab[],
  close_mode: BatchCloseMode | AppCloseMode,
  keep_tab_id: string | null,
) {
  const first = dirty_tabs[0];
  if (!first) return;
  stores.ui.tab_close_confirm = {
    open: true,
    tab_id: first.id,
    tab_title: first.title,
    pending_dirty_tab_ids: dirty_tabs.slice(1).map((t) => t.id),
    close_mode,
    keep_tab_id,
    apply_to_all: false,
    has_conflict: false,
  };
}

async function save_settings_tab(
  input: ActionRegistrationInput,
): Promise<SaveDirtyTabResult> {
  await input.registry.execute(ACTION_IDS.settings_save);
  return input.stores.op.get("settings.save").status === "error"
    ? "failed"
    : "saved";
}

export async function save_dirty_tab(
  input: ActionRegistrationInput,
  tab_id: string,
  options: { overwrite_disk?: boolean; raw?: boolean } = {},
): Promise<SaveDirtyTabResult> {
  const { stores, services } = input;
  const { overwrite_disk = false, raw = false } = options;
  const tab = stores.tab.tabs.find((entry) => entry.id === tab_id);
  if (!tab) return "failed";
  if (!tab.is_dirty) {
    return "saved";
  }

  if (tab.kind === "settings") {
    return save_settings_tab(input);
  }

  if (tab.kind === "document") {
    try {
      await services.document.save(tab_id);
      stores.tab.set_dirty(tab_id, false);
      return "saved";
    } catch {
      return "failed";
    }
  }

  const secondary_note = secondary_note_for(input, tab);
  if (secondary_note && !is_draft_note_path(secondary_note.meta.path)) {
    return save_secondary_tab(input, secondary_note, options);
  }

  const open_note = stores.editor.open_note;
  const is_active_untitled =
    stores.tab.active_tab_id === tab_id &&
    open_note &&
    is_draft_note_path(open_note.meta.path);
  if (is_active_untitled) {
    return "needs_path";
  }

  if (stores.tab.active_tab_id === tab_id) {
    if (overwrite_disk && tab.kind === "note") {
      services.note.skip_mtime_guard(tab.note_path);
    }
    const result = await services.note.save_note(null, true, "primary", {
      raw,
    });
    if (result.status === "saved") {
      if (tab.kind === "note") {
        services.tab.clear_conflict(tab.note_path);
      }
      return "saved";
    }
    if (result.status === "conflict" && tab.kind === "note") {
      services.tab.mark_conflict(tab.note_path);
      return "conflict";
    }
    return "failed";
  }

  const cached = stores.tab.get_cached_note(tab_id);
  if (cached) {
    if (is_draft_note_path(cached.meta.path)) {
      stores.tab.activate_tab(tab_id);
      stores.editor.set_open_note(cached);
      return "needs_path";
    }

    let new_mtime: number | null;
    try {
      new_mtime = await services.note.write_note_content(
        cached.meta.path,
        cached.markdown,
        overwrite_disk ? undefined : cached.meta.mtime_ms,
      );
    } catch (error) {
      services.tab.mark_conflict(cached.meta.path);
      return is_mtime_conflict(error) ? "conflict" : "failed";
    }
    services.tab.clear_conflict(cached.meta.path);
    stores.tab.set_dirty(tab_id, false);
    stores.tab.set_cached_note(tab_id, {
      ...cached,
      is_dirty: false,
      ...(new_mtime !== null && {
        meta: { ...cached.meta, mtime_ms: new_mtime },
      }),
    });
    return "saved";
  }

  return "failed";
}

// The secondary tab's note can also be open in the primary editor as a
// separate buffer. Both dirty buffers are written and the focused pane goes
// last, so its version is the one left on disk.
function list_secondary_tab_writes(
  input: ActionRegistrationInput,
  secondary_note: OpenNoteState,
): Array<"primary" | "secondary"> {
  const { stores } = input;
  const primary_note = stores.editor.open_note;
  const primary_dirty =
    primary_note?.meta.path === secondary_note.meta.path &&
    primary_note.is_dirty;
  const panes: Array<"primary" | "secondary"> = [];
  if (secondary_note.is_dirty) panes.push("secondary");
  if (primary_dirty) panes.push("primary");
  return stores.tab.active_pane === "secondary" ? panes.reverse() : panes;
}

async function save_secondary_tab(
  input: ActionRegistrationInput,
  secondary_note: OpenNoteState,
  options: { overwrite_disk?: boolean; raw?: boolean },
): Promise<SaveDirtyTabResult> {
  const { services } = input;
  const note_path = secondary_note.meta.path;
  for (const pane of list_secondary_tab_writes(input, secondary_note)) {
    if (options.overwrite_disk) {
      services.note.skip_mtime_guard(note_path);
    }
    const result = await services.note.save_note(null, true, pane, {
      raw: options.raw ?? false,
    });
    if (result.status === "conflict") {
      services.tab.mark_conflict(note_path);
      return "conflict";
    }
    if (result.status !== "saved") return "failed";
  }
  services.tab.clear_conflict(note_path);
  return "saved";
}

async function confirm_window_close(): Promise<void> {
  await tauri_invoke("confirm_window_close");
}

async function relaunch_app(): Promise<void> {
  const { relaunch } = await import("@tauri-apps/plugin-process");
  await relaunch();
}

export async function finish_app_close(mode: AppCloseMode): Promise<void> {
  if (mode === "relaunch") {
    await relaunch_app();
    return;
  }
  await confirm_window_close();
}

export async function execute_batch_close(
  input: ActionRegistrationInput,
): Promise<void> {
  const { stores } = input;
  const { close_mode, keep_tab_id } = stores.ui.tab_close_confirm;
  if (close_mode === "single") {
    return;
  }
  if (close_mode === "quit" || close_mode === "relaunch") {
    reset_close_confirm(stores);
    await finish_app_close(close_mode);
    return;
  }
  const tabs_to_close = list_tabs_for_batch_close(
    stores.tab.tabs,
    close_mode,
    keep_tab_id,
  );
  record_closed_tabs(stores, tabs_to_close);

  reset_close_confirm(stores);

  switch (close_mode) {
    case "all": {
      stores.tab.close_all_tabs();
      stores.editor.clear_open_note();
      break;
    }
    case "other": {
      if (keep_tab_id) {
        stores.tab.close_other_tabs(keep_tab_id);
        await open_active_tab_note(input);
      }
      break;
    }
    case "right": {
      if (keep_tab_id) {
        stores.tab.close_tabs_to_right(keep_tab_id);
        await open_active_tab_note(input);
      }
      break;
    }
  }

  close_unused_note_buffers(input, tabs_to_close);
}

export function point_dialog_at_conflict(
  stores: ActionRegistrationInput["stores"],
  tab_id: string,
  tab_title: string,
): void {
  stores.ui.tab_close_confirm = {
    ...stores.ui.tab_close_confirm,
    open: true,
    tab_id,
    tab_title,
    apply_to_all: false,
    has_conflict: true,
  };
}

export async function advance_or_finish_batch(
  input: ActionRegistrationInput,
): Promise<void> {
  const { stores } = input;
  const { pending_dirty_tab_ids } = stores.ui.tab_close_confirm;

  if (pending_dirty_tab_ids.length > 0) {
    const next_id = pending_dirty_tab_ids[0];
    const next_tab = stores.tab.tabs.find((t) => t.id === next_id);
    stores.ui.tab_close_confirm = {
      ...stores.ui.tab_close_confirm,
      tab_id: next_id ?? null,
      tab_title: next_tab?.title ?? "",
      pending_dirty_tab_ids: pending_dirty_tab_ids.slice(1),
      apply_to_all: false,
      has_conflict: false,
    };
    return;
  }

  await execute_batch_close(input);
}

export async function close_tab_immediate(
  input: ActionRegistrationInput,
  tab_id: TabId,
) {
  const { stores, services } = input;
  const tab = stores.tab.tabs.find((t) => t.id === tab_id);
  if (!tab) return;

  const was_active = stores.tab.active_tab_id === tab_id;

  // Drain any pending mode-transition / edit syncs before tearing down.
  // Matches `capture_active_tab_snapshot` for symmetry: closing the active
  // tab mid-source/visual transition can otherwise leave stale view state
  // (closed-note open_note + destroyed buffer) visible until the async
  // `open_active_tab_note` below resolves.
  if (was_active) {
    services.editor.flush();
  }

  push_closed_tab_history(stores, tab);

  if (promotes_secondary_on_close(stores, tab)) {
    await capture_secondary_tab_note(input);
  }
  stores.tab.close_tab(tab_id);
  const no_tabs_remain = !stores.tab.has_tabs;

  if (no_tabs_remain) {
    stores.editor.clear_open_note();
    stores.outline.clear();
  }

  close_unused_note_buffers(input, [tab]);
  if (tab.kind === "graph") {
    stores.graph.set_view_mode("neighborhood");
  }

  if (!no_tabs_remain && was_active) {
    await open_active_tab_note(input);
  }
}

export function list_tabs_for_batch_close(
  tabs: Tab[],
  close_mode: BatchCloseMode,
  keep_tab_id: string | null,
): Tab[] {
  switch (close_mode) {
    case "all":
      return tabs;
    case "other": {
      const keep = tabs.find((tab) => tab.id === keep_tab_id);
      if (!keep) return [];
      return tabs.filter(
        (tab) => tab.pane === keep.pane && tab.id !== keep.id && !tab.is_pinned,
      );
    }
    case "right": {
      const keep = tabs.find((tab) => tab.id === keep_tab_id);
      if (!keep) return [];
      const pane_tabs = tabs.filter((tab) => tab.pane === keep.pane);
      const index = pane_tabs.indexOf(keep);
      return pane_tabs.filter(
        (tab, tab_index) => tab_index > index && !tab.is_pinned,
      );
    }
  }
}

export function record_closed_tabs(
  stores: ActionRegistrationInput["stores"],
  tabs: Tab[],
): void {
  for (const tab of tabs) {
    push_closed_tab_history(stores, tab);
  }
}

// The primary editor keeps a buffer per note; a note still open in the
// primary pane keeps its buffer.
export function close_unused_note_buffers(
  input: ActionRegistrationInput,
  tabs: Tab[],
): void {
  for (const tab of tabs) {
    if (tab.kind !== "note") continue;
    if (input.stores.tab.find_tab_in_pane("primary", tab.note_path)) continue;
    input.services.editor.close_buffer?.(tab.note_path);
  }
}

function promotes_secondary_on_close(
  stores: ActionRegistrationInput["stores"],
  tab: Tab,
): boolean {
  return (
    tab.pane === "primary" &&
    stores.tab.is_split &&
    stores.tab.pane_tabs("primary").length === 1
  );
}

// Seeds the secondary cache from the primary editor, or from the unsaved text
// of a background primary tab, so the side pane opens on the live buffer
// instead of re-reading the file.
export function seed_secondary_cache(
  stores: ActionRegistrationInput["stores"],
  tab: Tab,
): void {
  if (tab.kind !== "note" || tab.pane !== "secondary") return;
  if (stores.tab.get_cached_note(tab.id)) return;
  const open_note = stores.editor.open_note;
  if (
    open_note &&
    paths_equal_ignore_case(open_note.meta.path, tab.note_path)
  ) {
    stores.tab.set_cached_note(tab.id, { ...open_note });
    return;
  }
  const primary_tab = stores.tab.find_tab_in_pane("primary", tab.note_path);
  const unsaved_note =
    primary_tab && stores.tab.get_cached_note(primary_tab.id);
  if (unsaved_note) stores.tab.set_cached_note(tab.id, { ...unsaved_note });
}

export async function activate_secondary_tab(
  input: ActionRegistrationInput,
  tab_id: TabId,
): Promise<void> {
  const { stores } = input;
  if (stores.tab.secondary_active_tab_id !== tab_id) {
    await capture_secondary_tab_note(input);
  }
  stores.tab.activate_tab(tab_id);
}

export async function open_note_in_secondary(
  input: ActionRegistrationInput,
  note_path: NotePath,
  title: string,
  cached_note: OpenNoteState | null = null,
): Promise<Tab | null> {
  const { stores } = input;
  const existing = stores.tab.find_tab_in_pane("secondary", note_path);
  if (existing) {
    await activate_secondary_tab(input, existing.id);
    return existing;
  }
  await capture_secondary_tab_note(input);
  const tab = try_open_tab(input, note_path, title, "secondary");
  if (!tab) return null;
  if (cached_note) stores.tab.set_cached_note(tab.id, cached_note);
  seed_secondary_cache(stores, tab);
  return tab;
}
