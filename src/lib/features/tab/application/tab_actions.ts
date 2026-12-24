import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import {
  activate_secondary_tab,
  advance_or_finish_batch,
  capture_active_tab_snapshot,
  close_unused_note_buffers,
  close_tab_immediate,
  ensure_tab_capacity,
  execute_batch_close,
  finish_app_close,
  list_tabs_for_batch_close,
  open_active_tab_note,
  open_existing_note_tab,
  open_note_in_secondary,
  point_dialog_at_conflict,
  record_closed_tabs,
  reset_close_confirm,
  save_dirty_tab,
  capture_secondary_tab_note,
  seed_secondary_cache,
  start_batch_close_confirm,
  try_open_tab,
} from "$lib/features/tab/application/tab_action_helpers";
import type { Pane, Tab, TabId } from "$lib/features/tab/types/tab";
import {
  can_open_in_secondary,
  other_pane,
} from "$lib/features/tab/state/tab_store.svelte";
import type { NotePath } from "$lib/shared/types/ids";
import { is_note_file } from "$lib/features/document";
import { is_draft_note_path } from "$lib/features/note";
import { note_name_from_path } from "$lib/shared/utils/path";
import { toast } from "$lib/shared/ui/toast";

export { capture_active_tab_snapshot, ensure_tab_capacity, try_open_tab };

export function register_tab_actions(input: ActionRegistrationInput) {
  const { registry, stores, services } = input;

  function find_tab(tab_id: string) {
    return stores.tab.tabs.find((tab) => tab.id === tab_id) ?? null;
  }

  async function activate_tab_and_open_note(tab_id: string) {
    const tab = find_tab(tab_id);
    if (!tab) return;
    if (tab.pane === "secondary") {
      await activate_secondary_tab(input, tab_id);
      return;
    }
    await capture_active_tab_snapshot(input);
    stores.tab.activate_tab(tab_id);
    await open_active_tab_note(input);
  }

  function focused_pane_tabs(): Tab[] {
    return stores.tab.pane_tabs(stores.tab.active_pane);
  }

  async function activate_focused_neighbour(offset: -1 | 1) {
    const tabs = focused_pane_tabs();
    const focused = stores.tab.focused_tab;
    if (!focused || tabs.length < 2) return;
    const index = tabs.indexOf(focused);
    const next = tabs[(index + offset + tabs.length) % tabs.length];
    if (next) await activate_tab_and_open_note(next.id);
  }

  async function open_note_in_primary(note_path: NotePath) {
    const previous_id = stores.tab.active_tab_id;
    await capture_active_tab_snapshot(input);
    const tab = try_open_tab(input, note_path, note_name_from_path(note_path));
    if (!tab || (await open_active_tab_note(input))) return;
    stores.tab.close_tab(tab.id);
    if (previous_id) stores.tab.activate_tab(previous_id);
    stores.tab.set_active_pane("secondary");
    await open_active_tab_note(input);
  }

  async function prepare_tab_for_move(tab: Tab) {
    if (tab.id === stores.tab.secondary_active_tab_id) {
      await capture_secondary_tab_note(input);
    } else if (tab.id === stores.tab.active_tab_id) {
      await capture_active_tab_snapshot(input);
    }
  }

  function open_single_close_confirm(tab_id: string, tab_title: string) {
    stores.ui.tab_close_confirm = {
      open: true,
      tab_id,
      tab_title,
      pending_dirty_tab_ids: [],
      close_mode: "single",
      keep_tab_id: null,
      apply_to_all: false,
      has_conflict: false,
    };
  }

  function report_failed_save(tab_id: string) {
    toast.error(`Could not save "${find_tab(tab_id)?.title ?? "this tab"}"`);
  }

  registry.register({
    id: ACTION_IDS.tab_activate,
    label: "Activate Tab",
    when: () => stores.tab.has_tabs,
    execute: async (tab_id: unknown) => {
      const id = String(tab_id);
      if (!find_tab(id)) {
        return;
      }
      await activate_tab_and_open_note(id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_activate_by_index,
    label: "Switch to Tab by Number",
    when: () => stores.tab.has_tabs,
    execute: async (index: unknown) => {
      const i = Number(index);
      const tab = focused_pane_tabs()[i];
      if (!tab) return;
      if (stores.tab.focused_tab?.id === tab.id) return;

      await activate_tab_and_open_note(tab.id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_close,
    label: "Close Tab",
    shortcut: "CmdOrCtrl+W",
    when: () => stores.tab.has_tabs,
    execute: async (tab_id_arg?: unknown) => {
      const tab_id =
        typeof tab_id_arg === "string"
          ? tab_id_arg
          : (stores.tab.focused_tab?.id ?? null);
      if (!tab_id) return;

      const tab = find_tab(tab_id);
      if (!tab) return;

      if (tab.is_pinned && !tab_id_arg) return;

      if (tab.is_dirty) {
        open_single_close_confirm(tab.id, tab.title);
        return;
      }

      await close_tab_immediate(input, tab_id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_show_active,
    label: "Show Active Tab",
    when: () => stores.tab.active_tab !== null,
    execute: async () => {
      await open_active_tab_note(input);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_close_other,
    label: "Close Other Tabs",
    when: () => stores.tab.tabs.length > 1,
    execute: async (tab_id: unknown) => {
      const id = String(tab_id);
      const closable = list_tabs_for_batch_close(stores.tab.tabs, "other", id);
      const dirty = closable.filter((t) => t.is_dirty);

      if (dirty.length > 0) {
        start_batch_close_confirm(stores, dirty, "other", id);
        return;
      }

      record_closed_tabs(stores, closable);
      stores.tab.close_other_tabs(id);
      close_unused_note_buffers(input, closable);
      await open_active_tab_note(input);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_close_right,
    label: "Close Tabs to the Right",
    execute: async (tab_id: unknown) => {
      const id = String(tab_id);
      const right_tabs = list_tabs_for_batch_close(
        stores.tab.tabs,
        "right",
        id,
      );
      const dirty = right_tabs.filter((t) => t.is_dirty);

      if (dirty.length > 0) {
        start_batch_close_confirm(stores, dirty, "right", id);
        return;
      }

      record_closed_tabs(stores, right_tabs);
      stores.tab.close_tabs_to_right(id);
      close_unused_note_buffers(input, right_tabs);
      await open_active_tab_note(input);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_close_all,
    label: "Close All Tabs",
    execute: () => {
      const dirty = stores.tab.get_dirty_tabs();

      if (dirty.length > 0) {
        start_batch_close_confirm(stores, dirty, "all", null);
        return;
      }

      const tabs_to_close = list_tabs_for_batch_close(
        stores.tab.tabs,
        "all",
        null,
      );
      record_closed_tabs(stores, tabs_to_close);
      stores.tab.close_all_tabs();
      close_unused_note_buffers(input, tabs_to_close);
      stores.editor.clear_open_note();
    },
  });

  registry.register({
    id: ACTION_IDS.tab_next,
    label: "Next Tab",
    when: () => focused_pane_tabs().length > 1,
    execute: () => activate_focused_neighbour(1),
  });

  registry.register({
    id: ACTION_IDS.tab_prev,
    label: "Previous Tab",
    when: () => focused_pane_tabs().length > 1,
    execute: () => activate_focused_neighbour(-1),
  });

  registry.register({
    id: ACTION_IDS.tab_go_to_last_used,
    label: "Go to Last Used Tab",
    when: () =>
      stores.tab.mru_previous_tab_id_in(stores.tab.active_pane) !== null,
    execute: async () => {
      const last_used_id = stores.tab.mru_previous_tab_id_in(
        stores.tab.active_pane,
      );
      if (!last_used_id) return;
      await activate_tab_and_open_note(last_used_id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_reopen_closed,
    label: "Reopen Closed Tab",
    shortcut: "CmdOrCtrl+Shift+T",
    when: () => stores.tab.closed_tab_history.length > 0,
    execute: async () => {
      const entry = stores.tab.pop_closed_history();
      if (!entry) return;

      if (entry.kind === "note" && entry.pane === "secondary") {
        const draft = entry.draft_note
          ? { ...entry.draft_note, is_dirty: true }
          : null;
        const tab = await open_note_in_secondary(
          input,
          entry.note_path,
          entry.title,
          draft,
        );
        if (tab && draft) stores.tab.set_dirty(tab.id, true);
        return;
      }

      if (
        entry.kind === "note" &&
        (await open_existing_note_tab(input, entry.note_path))
      ) {
        return;
      }

      await capture_active_tab_snapshot(input);

      if (entry.kind === "document") {
        stores.tab.open_document_tab(
          entry.file_path,
          entry.title,
          entry.file_type,
        );
        return;
      }

      const tab = try_open_tab(input, entry.note_path, entry.title);
      if (!tab) return;

      if (entry.cursor || entry.scroll_fraction > 0) {
        stores.tab.set_snapshot(tab.id, {
          scroll_fraction: entry.scroll_fraction,
          cursor: entry.cursor,
          cursor_offset: 0,
          markdown_cursor_offset: 0,
        });
      }

      if (entry.draft_note) {
        const draft_note = {
          ...entry.draft_note,
          is_dirty: true,
        };
        stores.editor.set_open_note(draft_note);
        stores.tab.set_cached_note(tab.id, draft_note);
        stores.tab.set_dirty(tab.id, true);
        return;
      }

      const result = await services.note.open_note(entry.note_path, false);
      if (result.status === "opened") {
        stores.ui.set_selected_folder_path(result.selected_folder_path);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.tab_pin,
    label: "Pin Tab",
    execute: (tab_id: unknown) => {
      stores.tab.pin_tab(String(tab_id));
    },
  });

  registry.register({
    id: ACTION_IDS.tab_unpin,
    label: "Unpin Tab",
    execute: (tab_id: unknown) => {
      stores.tab.unpin_tab(String(tab_id));
    },
  });

  registry.register({
    id: ACTION_IDS.tab_move_left,
    label: "Move Tab Left",
    shortcut: "CmdOrCtrl+Alt+Left",
    when: () => stores.tab.focused_tab !== null,
    execute: () => {
      const focused = stores.tab.focused_tab;
      if (focused) stores.tab.move_tab_left(focused.id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_move_right,
    label: "Move Tab Right",
    shortcut: "CmdOrCtrl+Alt+Right",
    when: () => stores.tab.focused_tab !== null,
    execute: () => {
      const focused = stores.tab.focused_tab;
      if (focused) stores.tab.move_tab_right(focused.id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_copy_path,
    label: "Copy File Path",
    execute: async (tab_id: unknown) => {
      const id = String(tab_id);
      const tab = find_tab(id);
      if (!tab) return;

      if (tab.kind !== "note" && tab.kind !== "document") return;
      const path = tab.kind === "note" ? tab.note_path : tab.file_path;
      try {
        await services.clipboard.copy_text(path);
        toast.success("Path copied");
      } catch {
        toast.error("Failed to copy path");
      }
    },
  });

  registry.register({
    id: ACTION_IDS.tab_reveal_in_tree,
    label: "Reveal in File Tree",
    execute: async (tab_id: unknown) => {
      const id = String(tab_id);
      const tab = find_tab(id);
      if (!tab) return;

      if (tab.kind !== "note") return;
      await registry.execute(ACTION_IDS.filetree_reveal_note, {
        note_path: tab.note_path,
      });
    },
  });

  registry.register({
    id: ACTION_IDS.tab_confirm_close_save,
    label: "Save and Close Tab",
    execute: async () => {
      const { tab_id, close_mode, apply_to_all, pending_dirty_tab_ids } =
        stores.ui.tab_close_confirm;
      if (!tab_id) return;

      const active_saved = await save_dirty_tab(input, tab_id);
      if (active_saved === "failed") {
        report_failed_save(tab_id);
        return;
      }
      if (active_saved === "conflict") {
        point_dialog_at_conflict(stores, tab_id, find_tab(tab_id)?.title ?? "");
        return;
      }
      if (active_saved === "needs_path") {
        stores.ui.tab_close_confirm = {
          ...stores.ui.tab_close_confirm,
          open: false,
        };
        await registry.execute(ACTION_IDS.note_request_save, {
          source: "tab_close",
        });
        return;
      }

      if (close_mode === "single") {
        reset_close_confirm(stores);
        await close_tab_immediate(input, tab_id);
        return;
      }

      if (apply_to_all) {
        for (const pending_id of pending_dirty_tab_ids) {
          const saved = await save_dirty_tab(input, pending_id);
          if (saved === "conflict") {
            stores.ui.tab_close_confirm = {
              ...stores.ui.tab_close_confirm,
              tab_id: pending_id,
              tab_title: find_tab(pending_id)?.title ?? "",
              pending_dirty_tab_ids: pending_dirty_tab_ids.filter(
                (id) => id !== pending_id,
              ),
              apply_to_all: false,
              has_conflict: true,
            };
            return;
          }
          if (saved === "failed") {
            report_failed_save(pending_id);
            stores.ui.tab_close_confirm = {
              ...stores.ui.tab_close_confirm,
              tab_id: pending_id,
              tab_title: find_tab(pending_id)?.title ?? "",
              pending_dirty_tab_ids: pending_dirty_tab_ids.filter(
                (id) => id !== pending_id,
              ),
              apply_to_all: false,
            };
            return;
          }
          if (saved === "needs_path") {
            stores.ui.tab_close_confirm = {
              ...stores.ui.tab_close_confirm,
              open: false,
              tab_id: pending_id,
              tab_title: find_tab(pending_id)?.title ?? "",
              pending_dirty_tab_ids: pending_dirty_tab_ids.filter(
                (id) => id !== pending_id,
              ),
            };
            await registry.execute(ACTION_IDS.note_request_save, {
              source: "tab_close",
            });
            return;
          }
        }
        await execute_batch_close(input);
        return;
      }

      await advance_or_finish_batch(input);
    },
  });

  // The only path allowed to bypass the mtime guard, and it is reachable only
  // from the user clicking "Overwrite disk" on a conflicted tab.
  registry.register({
    id: ACTION_IDS.tab_confirm_close_overwrite,
    label: "Overwrite Disk and Close Tab",
    execute: async () => {
      const { tab_id } = stores.ui.tab_close_confirm;
      if (!tab_id) return;

      const overwritten = await save_dirty_tab(input, tab_id, {
        overwrite_disk: true,
      });
      if (overwritten !== "saved") {
        if (overwritten === "failed") report_failed_save(tab_id);
        return;
      }

      stores.ui.tab_close_confirm = {
        ...stores.ui.tab_close_confirm,
        has_conflict: false,
      };

      if (stores.ui.tab_close_confirm.close_mode === "single") {
        reset_close_confirm(stores);
        await close_tab_immediate(input, tab_id);
        return;
      }

      await advance_or_finish_batch(input);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_confirm_close_discard,
    label: "Discard and Close Tab",
    execute: async () => {
      const { tab_id, close_mode, apply_to_all, pending_dirty_tab_ids } =
        stores.ui.tab_close_confirm;
      if (!tab_id) return;

      stores.tab.set_dirty(tab_id, false);

      if (close_mode === "single") {
        reset_close_confirm(stores);
        await close_tab_immediate(input, tab_id);
        return;
      }

      if (apply_to_all) {
        for (const pending_id of pending_dirty_tab_ids) {
          stores.tab.set_dirty(pending_id, false);
        }
        await execute_batch_close(input);
        return;
      }

      await advance_or_finish_batch(input);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_cancel_close,
    label: "Cancel Close Tab",
    execute: () => {
      reset_close_confirm(stores);
    },
  });

  registry.register({
    id: ACTION_IDS.app_close_requested,
    label: "Close Window",
    execute: async (requested_mode?: unknown) => {
      const mode = requested_mode === "relaunch" ? "relaunch" : "quit";
      services.editor.flush();
      const dirty = stores.tab.get_dirty_tabs();
      const open_note = stores.editor.open_note;
      const active_tab = stores.tab.active_tab;
      if (
        open_note?.is_dirty &&
        active_tab?.kind === "note" &&
        active_tab.note_path === open_note.meta.path &&
        !dirty.some((tab) => tab.id === active_tab.id)
      ) {
        dirty.unshift(active_tab);
      }
      if (dirty.length === 0) {
        await finish_app_close(mode);
        return;
      }
      start_batch_close_confirm(stores, dirty, mode, null);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_open_to_side,
    label: "Open to Side",
    execute: async (note_path_raw: unknown) => {
      const note_path = String(note_path_raw) as NotePath;
      if (!is_note_file(note_path) && !is_draft_note_path(note_path)) {
        await registry.execute(ACTION_IDS.document_open, note_path);
        return;
      }
      if (stores.tab.active_pane === "secondary") {
        await open_note_in_primary(note_path);
        return;
      }
      await open_note_in_secondary(
        input,
        note_path,
        note_name_from_path(note_path),
      );
    },
  });

  registry.register({
    id: ACTION_IDS.tab_toggle_split,
    label: "Split Editor",
    shortcut: "CmdOrCtrl+\\",
    execute: async () => {
      if (stores.tab.is_split) {
        await capture_secondary_tab_note(input);
        stores.tab.join_panes();
        await open_active_tab_note(input);
        return;
      }
      const active = stores.tab.active_tab;
      if (!active || active.kind !== "note") return;
      await open_note_in_secondary(input, active.note_path, active.title);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_move_to_pane,
    label: "Move to Other Pane",
    execute: async (tab_id: unknown, pane?: unknown, before_id?: unknown) => {
      const tab = find_tab(String(tab_id));
      if (!tab || !can_open_in_secondary(tab)) return;
      const target = (pane as Pane | undefined) ?? other_pane(tab.pane);
      if (target === tab.pane) return;
      await prepare_tab_for_move(tab);
      const moved = stores.tab.move_tab_to_pane(
        tab.id,
        target,
        (before_id as TabId | undefined) ?? null,
      );
      if (moved) seed_secondary_cache(stores, moved);
      await open_active_tab_note(input);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_toggle_split_direction,
    label: "Toggle Split Direction",
    when: () => stores.tab.is_split,
    execute: () => {
      stores.tab.toggle_split_direction();
    },
  });

  registry.register({
    id: ACTION_IDS.tab_set_active_pane,
    label: "Set Active Pane",
    execute: (pane: unknown) => {
      stores.tab.set_active_pane(pane as Pane);
    },
  });
}
