import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import {
  advance_or_finish_batch,
  capture_active_tab_snapshot,
  close_editor_buffers,
  close_tab_immediate,
  confirm_window_close,
  ensure_tab_capacity,
  execute_batch_close,
  list_tabs_for_batch_close,
  open_active_tab_note,
  point_dialog_at_conflict,
  record_closed_tabs,
  reset_close_confirm,
  save_dirty_tab,
  capture_secondary_tab_note,
  start_batch_close_confirm,
  try_open_tab,
} from "$lib/features/tab/application/tab_action_helpers";
import type { Tab } from "$lib/features/tab/types/tab";
import { toast } from "$lib/shared/ui/toast";

export { capture_active_tab_snapshot, ensure_tab_capacity, try_open_tab };

export function register_tab_actions(input: ActionRegistrationInput) {
  const { registry, stores, services } = input;

  function find_tab(tab_id: string) {
    return stores.tab.tabs.find((tab) => tab.id === tab_id) ?? null;
  }

  async function activate_tab_and_open_note(tab_id: string) {
    await capture_active_tab_snapshot(input);
    stores.tab.activate_tab(tab_id);
    const activated = stores.tab.active_tab;
    if (activated) {
      stores.tab.set_active_pane(activated.pane);
    }
    await open_active_tab_note(input);
  }

  function seed_secondary_cache(tab: Tab) {
    if (tab.kind !== "note") return;
    const open_note = stores.editor.open_note;
    if (open_note && open_note.meta.path === tab.note_path) {
      stores.tab.set_cached_note(tab.id, { ...open_note });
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
      const tab = stores.tab.tabs[i];
      if (!tab) return;
      if (stores.tab.active_tab_id === tab.id) return;

      await activate_tab_and_open_note(tab.id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_close,
    label: "Close Tab",
    shortcut: "CmdOrCtrl+W",
    when: () => stores.tab.has_tabs,
    execute: async (tab_id_arg?: unknown) => {
      if (
        !tab_id_arg &&
        stores.tab.is_split &&
        stores.tab.active_pane === "secondary"
      ) {
        const secondary = stores.tab.secondary_tab;
        if (secondary?.is_dirty) {
          open_single_close_confirm(secondary.id, secondary.title);
        } else if (secondary) {
          await close_tab_immediate(input, secondary.id);
        }
        return;
      }

      const tab_id =
        typeof tab_id_arg === "string" ? tab_id_arg : stores.tab.active_tab_id;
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
    id: ACTION_IDS.tab_close_other,
    label: "Close Other Tabs",
    when: () => stores.tab.tabs.length > 1,
    execute: async (tab_id: unknown) => {
      const id = String(tab_id);
      const closable = stores.tab.tabs.filter(
        (t) => t.id !== id && !t.is_pinned,
      );
      const dirty = closable.filter((t) => t.is_dirty);

      if (dirty.length > 0) {
        start_batch_close_confirm(stores, dirty, "other", id);
        return;
      }

      const tabs_to_close = list_tabs_for_batch_close(
        stores.tab.tabs,
        "other",
        id,
      );
      record_closed_tabs(stores, tabs_to_close);
      close_editor_buffers(
        input,
        tabs_to_close
          .filter((tab): tab is Tab & { kind: "note" } => tab.kind === "note")
          .map((tab) => tab.note_path),
      );
      stores.tab.close_other_tabs(id);
      await open_active_tab_note(input);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_close_right,
    label: "Close Tabs to the Right",
    execute: async (tab_id: unknown) => {
      const id = String(tab_id);
      const index = stores.tab.tabs.findIndex((t) => t.id === id);
      if (index === -1) return;

      const right_tabs = stores.tab.tabs.filter(
        (t, i) => i > index && !t.is_pinned,
      );
      const dirty = right_tabs.filter((t) => t.is_dirty);

      if (dirty.length > 0) {
        start_batch_close_confirm(stores, dirty, "right", id);
        return;
      }

      const tabs_to_close = list_tabs_for_batch_close(
        stores.tab.tabs,
        "right",
        id,
      );
      record_closed_tabs(stores, tabs_to_close);
      close_editor_buffers(
        input,
        tabs_to_close
          .filter((tab): tab is Tab & { kind: "note" } => tab.kind === "note")
          .map((tab) => tab.note_path),
      );
      stores.tab.close_tabs_to_right(id);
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
      close_editor_buffers(
        input,
        tabs_to_close
          .filter((tab): tab is Tab & { kind: "note" } => tab.kind === "note")
          .map((tab) => tab.note_path),
      );
      stores.tab.close_all_tabs();
      stores.editor.clear_open_note();
    },
  });

  registry.register({
    id: ACTION_IDS.tab_next,
    label: "Next Tab",
    when: () => stores.tab.tabs.length > 1,
    execute: async () => {
      const tabs = stores.tab.tabs;
      const current_index = stores.tab.active_tab_index;
      if (current_index === -1) return;

      const next_index = (current_index + 1) % tabs.length;
      const next_tab = tabs[next_index];
      if (!next_tab) return;
      await activate_tab_and_open_note(next_tab.id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_prev,
    label: "Previous Tab",
    when: () => stores.tab.tabs.length > 1,
    execute: async () => {
      const tabs = stores.tab.tabs;
      const current_index = stores.tab.active_tab_index;
      if (current_index === -1) return;

      const prev_index = (current_index - 1 + tabs.length) % tabs.length;
      const prev_tab = tabs[prev_index];
      if (!prev_tab) return;
      await activate_tab_and_open_note(prev_tab.id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_go_to_last_used,
    label: "Go to Last Used Tab",
    when: () => stores.tab.mru_previous_tab_id !== null,
    execute: async () => {
      const last_used_id = stores.tab.mru_previous_tab_id;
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
    when: () => stores.tab.active_tab_id !== null,
    execute: () => {
      if (!stores.tab.active_tab_id) return;
      stores.tab.move_tab_left(stores.tab.active_tab_id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_move_right,
    label: "Move Tab Right",
    shortcut: "CmdOrCtrl+Alt+Right",
    when: () => stores.tab.active_tab_id !== null,
    execute: () => {
      if (!stores.tab.active_tab_id) return;
      stores.tab.move_tab_right(stores.tab.active_tab_id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_copy_path,
    label: "Copy File Path",
    execute: async (tab_id: unknown) => {
      const id = String(tab_id);
      const tab = find_tab(id);
      if (!tab) return;

      if (
        tab.kind === "graph" ||
        tab.kind === "search_graph" ||
        tab.kind === "bases" ||
        tab.kind === "assistant_session" ||
        tab.kind === "assistant_proposals"
      )
        return;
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
    execute: async () => {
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
        await confirm_window_close();
        return;
      }
      start_batch_close_confirm(stores, dirty, "quit", null);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_open_to_side,
    label: "Open to Side",
    execute: async (note_path_raw: unknown) => {
      const note_path = String(note_path_raw);
      const existing = stores.tab.find_tab_by_path(
        note_path as import("$lib/shared/types/ids").NotePath,
      );
      if (existing?.pane !== "secondary") {
        await capture_secondary_tab_note(input);
      }
      if (existing) {
        seed_secondary_cache(existing);
        stores.tab.open_to_side(existing.id);
        return;
      }

      await capture_active_tab_snapshot(input);
      const tab = try_open_tab(
        input,
        note_path as import("$lib/shared/types/ids").NotePath,
        note_path.split("/").pop()?.replace(/\.md$/, "") ?? note_path,
      );
      if (!tab) return;
      seed_secondary_cache(tab);
      stores.tab.open_to_side(tab.id);
    },
  });

  registry.register({
    id: ACTION_IDS.tab_toggle_split,
    label: "Toggle Split View",
    shortcut: "CmdOrCtrl+\\",
    execute: async () => {
      if (stores.tab.is_split) {
        await capture_secondary_tab_note(input);
        stores.tab.unseat_secondary();
        return;
      }
      const active = stores.tab.active_tab;
      if (!active || active.kind !== "note") return;
      seed_secondary_cache(active);
      stores.tab.open_to_side(active.id);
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
      stores.tab.set_active_pane(
        pane as import("$lib/features/tab/types/tab").Pane,
      );
    },
  });
}
