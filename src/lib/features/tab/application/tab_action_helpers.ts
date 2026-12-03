import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { Tab, TabId } from "$lib/features/tab/types/tab";
import { is_draft_note_path } from "$lib/features/note";
import type { NotePath } from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import {
  parent_folder_path,
  paths_equal_ignore_case,
} from "$lib/shared/utils/path";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";
import { toast } from "$lib/shared/ui/toast";
import { error_message } from "$lib/shared/utils/error_message";

type BatchCloseMode = "all" | "other" | "right";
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
  const { stores, services } = input;
  const max = stores.ui.editor_settings.max_open_tabs;
  if (stores.tab.tabs.length < max) return true;

  const victim = stores.tab.find_evictable_tab();
  if (!victim) {
    toast.error("All tabs have unsaved changes. Save or close a tab first.");
    return false;
  }

  push_closed_tab_history(stores, victim);
  stores.tab.close_tab(victim.id);
  if (victim.kind === "note") {
    services.editor.close_buffer?.(victim.note_path);
  }
  return true;
}

export function try_open_tab(
  input: ActionRegistrationInput,
  note_path: NotePath,
  title: string,
): Tab | null {
  const { stores } = input;
  const existing = stores.tab.find_tab_by_path(note_path);
  if (existing) {
    stores.tab.activate_tab(existing.id);
    return existing;
  }
  if (!ensure_tab_capacity(input)) return null;
  return stores.tab.open_tab(note_path, title);
}

export async function capture_active_tab_snapshot(
  input: ActionRegistrationInput,
) {
  const { stores, services } = input;
  const active_id = stores.tab.active_tab_id;
  if (!active_id) return;

  services.editor.flush();

  const cursor = stores.editor.cursor;
  const mode = stores.editor.editor_mode;
  const markdown_cursor_offset =
    mode === "source" && !stores.editor.split_view
      ? stores.editor.cursor_offset
      : services.editor.get_cursor_markdown_offset();

  stores.tab.set_snapshot(active_id, {
    scroll_fraction: services.editor.get_scroll_fraction(),
    cursor,
    cursor_offset: stores.editor.cursor_offset,
    markdown_cursor_offset,
  });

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
  }
}

function secondary_note_for(
  input: ActionRegistrationInput,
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

export async function open_active_tab_note(input: ActionRegistrationInput) {
  const { stores, services } = input;
  const active_tab = stores.tab.active_tab;
  if (!active_tab || active_tab.kind !== "note") {
    stores.editor.clear_open_note();
    stores.outline.clear();
    return;
  }

  if (active_tab.pane === "secondary") {
    // The primary editor keeps rendering `open_note` while the secondary pane
    // is active; if no primary tab owns that note anymore (its tab closed),
    // clear it so the pane doesn't ghost the closed note.
    const open_path = stores.editor.open_note?.meta.path;
    const has_primary_owner =
      open_path != null &&
      stores.tab.tabs.some(
        (t) =>
          t.kind === "note" &&
          t.pane === "primary" &&
          paths_equal_ignore_case(t.note_path, open_path),
      );
    if (open_path && !has_primary_owner) {
      stores.editor.clear_open_note();
      stores.outline.clear();
    }
    return;
  }

  const current_note = stores.editor.open_note;
  if (current_note && current_note.meta.path === active_tab.note_path) {
    return;
  }

  stores.ui.clear_selected_items();

  const snapshot = stores.tab.get_snapshot(active_tab.id);

  if (snapshot) {
    stores.editor.set_pending_cursor_restore({
      markdown_cursor_offset: snapshot.markdown_cursor_offset,
      source_cursor_offset: snapshot.cursor_offset,
      scroll_fraction: snapshot.scroll_fraction,
    });
  }

  const cached = stores.tab.get_cached_note(active_tab.id);
  if (cached) {
    stores.editor.set_open_note(cached);
    const folder = parent_folder_path(active_tab.note_path);
    stores.ui.set_selected_folder_path(folder);
    if (snapshot) {
      stores.editor.set_cursor_offset(snapshot.cursor_offset);
    }
    return;
  }

  const result = await services.note.open_note(active_tab.note_path, false);
  if (result.status === "opened") {
    stores.ui.set_selected_folder_path(result.selected_folder_path);
    if (snapshot) {
      stores.editor.set_cursor_offset(snapshot.cursor_offset);
    }
  }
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
  close_mode: "all" | "other" | "right" | "quit",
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

export async function confirm_window_close(): Promise<void> {
  await tauri_invoke("confirm_window_close");
}

export async function execute_batch_close(
  input: ActionRegistrationInput,
): Promise<void> {
  const { stores } = input;
  const { close_mode, keep_tab_id } = stores.ui.tab_close_confirm;
  if (close_mode === "single") {
    return;
  }
  if (close_mode === "quit") {
    reset_close_confirm(stores);
    await confirm_window_close();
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

  close_editor_buffers(
    input,
    tabs_to_close
      .filter((tab): tab is Tab & { kind: "note" } => tab.kind === "note")
      .map((tab) => tab.note_path),
  );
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

  stores.tab.close_tab(tab_id);
  const no_tabs_remain = !stores.tab.has_tabs;

  if (no_tabs_remain) {
    stores.editor.clear_open_note();
    stores.outline.clear();
  }

  if (tab.kind === "note") {
    services.editor.close_buffer?.(tab.note_path);
  }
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
    case "other":
      if (!keep_tab_id) return [];
      return tabs.filter((tab) => tab.id !== keep_tab_id && !tab.is_pinned);
    case "right": {
      if (!keep_tab_id) return [];
      const index = tabs.findIndex((tab) => tab.id === keep_tab_id);
      if (index === -1) return [];
      return tabs.filter(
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

export function close_editor_buffers(
  input: ActionRegistrationInput,
  note_paths: NotePath[],
): void {
  for (const note_path of note_paths) {
    input.services.editor.close_buffer?.(note_path);
  }
}
