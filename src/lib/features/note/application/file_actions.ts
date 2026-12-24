import { follow_moved_paths } from "$lib/features/assistant";
import { open_active_tab_note } from "$lib/features/tab";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import {
  detect_file_type,
  detect_openable_type,
  type DocumentFileType,
} from "$lib/features/document";
import { as_note_path } from "$lib/shared/types/ids";
import { error_message } from "$lib/shared/utils/error_message";
import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import { build_file_path_from_name } from "$lib/features/note/application/note_action_helpers";

const is_drawing_type = (file_type: string) =>
  file_type === "canvas" || file_type === "excalidraw";

export function register_file_actions(input: ActionRegistrationInput) {
  const { registry, stores, services } = input;
  function target_path(value?: unknown): string | null {
    if (typeof value === "string") return value;
    const tab = stores.tab.active_tab;
    return tab?.kind === "document"
      ? tab.file_path
      : tab?.kind === "note"
        ? tab.note_path
        : null;
  }
  async function copy(
    action: "save_file_as" | "duplicate_file",
    value?: unknown,
  ) {
    const path = target_path(value);
    if (!path) return;
    try {
      stores.ui.system_dialog_open = true;
      await services.note[action](path);
      await input.workspace_reconcile?.({ refresh_tree: true });
    } catch (error) {
      toast_error(
        action === "save_file_as"
          ? "Couldn't save the file as a copy"
          : "Couldn't duplicate the file",
        error,
      );
    } finally {
      stores.ui.system_dialog_open = false;
    }
  }
  // A drawing and a text file keep their unsaved changes in different stores, so
  // a rename from one to the other opens the file again.
  function type_to_reopen_as(
    from: string,
    to: string,
  ): DocumentFileType | null {
    const tab = stores.tab.tabs.find(
      (entry) => entry.kind === "document" && entry.file_path === from,
    );
    const file_type = detect_openable_type(to.split("/").at(-1) ?? to);
    if (tab?.kind !== "document" || !file_type || tab.file_type === file_type)
      return null;
    return is_drawing_type(tab.file_type) || is_drawing_type(file_type)
      ? file_type
      : null;
  }
  async function reopen_file(path: string, file_type: DocumentFileType) {
    const vault_id = stores.vault.vault?.id;
    try {
      await services.document.save(path);
      const unsaved = await input.save_boards_under?.(path);
      if (unsaved) throw new Error(unsaved);
    } catch (error) {
      toast_error("Couldn't save the file", error);
      return;
    }
    if (stores.vault.vault?.id !== vault_id) return;
    services.document.close_document(path);
    await registry.execute(ACTION_IDS.canvas_close, path);
    stores.tab.set_dirty(path, false);
    stores.tab.update_tab_path(
      as_note_path(path),
      as_note_path(path),
      file_type,
    );
    if (!is_drawing_type(file_type)) {
      await services.document.open_document(path, path, file_type);
    } else if (stores.tab.active_tab_id === path) {
      await registry.execute(ACTION_IDS.canvas_open, path);
    }
  }
  // The index can be busy for seconds after the file has its new path. The open
  // files get the path before that, or a save would make the old file again. The
  // repair of the boards reads the new path from the index.
  async function rename_file(from: string, to: string) {
    const unsaved = await input.save_boards_under?.(from);
    if (unsaved) throw new Error(unsaved);
    const new_type = type_to_reopen_as(from, to);
    if (new_type) await services.document.save(from);
    let reopened: Promise<void> | undefined;
    const vault_id = stores.vault.vault?.id;
    const moves = [{ from, to }];
    await services.note.rename_file(from, to, () => {
      if (stores.vault.vault?.id !== vault_id) return;
      input.follow_open_files?.(moves);
      services.document.rename_document(from, to);
      stores.tab.update_tab_path(
        as_note_path(from),
        as_note_path(to),
        new_type ? undefined : (detect_file_type(to) ?? undefined),
      );
      if (new_type) reopened = reopen_file(to, new_type);
    });
    await reopened;
    const { on_files_moved: _, ...rest } = input;
    const on_files_moved = input.repair_boards_after_moves;
    follow_moved_paths(
      on_files_moved ? { ...rest, on_files_moved } : rest,
      vault_id,
      moves,
    );
  }
  registry.register({
    id: ACTION_IDS.file_save_as,
    label: "Save As",
    execute: (path) => copy("save_file_as", path),
  });
  registry.register({
    id: ACTION_IDS.file_duplicate,
    label: "Duplicate File",
    execute: (path) => copy("duplicate_file", path),
  });
  for (const mode of ["rename", "delete"] as const) {
    registry.register({
      id:
        mode === "rename"
          ? ACTION_IDS.file_request_rename
          : ACTION_IDS.file_request_delete,
      label: mode === "rename" ? "Rename File" : "Delete File",
      execute: (value) => {
        const path = target_path(value);
        if (!path || /\.md$/i.test(path) || stores.ui.file_dialog.pending)
          return;
        stores.ui.file_dialog = {
          mode,
          path,
          new_name: path.split("/").pop() ?? path,
          pending: false,
          error: null,
        };
      },
    });
  }
  registry.register({
    id: ACTION_IDS.file_update_name,
    label: "Set Filename",
    execute: (name) => {
      if (stores.ui.file_dialog.pending || typeof name !== "string") return;
      stores.ui.file_dialog = {
        ...stores.ui.file_dialog,
        new_name: name,
        error: null,
      };
    },
  });
  registry.register({
    id: ACTION_IDS.file_cancel,
    label: "Cancel File Action",
    execute: () => {
      if (!stores.ui.file_dialog.pending)
        stores.ui.file_dialog = {
          mode: null,
          path: "",
          new_name: "",
          pending: false,
          error: null,
        };
    },
  });
  registry.register({
    id: ACTION_IDS.file_confirm,
    label: "Confirm File Action",
    execute: async () => {
      const dialog = stores.ui.file_dialog;
      if (!dialog.mode || dialog.pending) return;
      stores.ui.file_dialog = { ...dialog, pending: true, error: null };
      try {
        if (dialog.mode === "rename") {
          const target = build_file_path_from_name(
            dialog.path,
            dialog.new_name,
          );
          if (target !== dialog.path) {
            if (stores.tab.tabs.some((tab) => tab.id === target))
              throw new Error("The destination is already open");
            await rename_file(dialog.path, target);
          }
        } else {
          await services.note.delete_file(dialog.path);
          const active_before_close = stores.tab.active_tab_id;
          for (const tab of [...stores.tab.tabs]) {
            if (tab.kind !== "document" || tab.file_path !== dialog.path)
              continue;
            services.document.close_document(tab.id);
            stores.tab.close_tab(tab.id);
          }
          if (stores.tab.active_tab_id !== active_before_close) {
            await open_active_tab_note(input);
          }
        }
        await input.workspace_reconcile?.({ refresh_tree: true });
        stores.ui.file_dialog = {
          mode: null,
          path: "",
          new_name: "",
          pending: false,
          error: null,
        };
      } catch (error) {
        stores.ui.file_dialog = {
          ...dialog,
          pending: false,
          error: error_message(error),
        };
      }
    },
  });
  const copy_markdown = registry
    .get_all()
    .find((action) => action.id === ACTION_IDS.note_copy_markdown);
  if (copy_markdown)
    registry.register({
      ...copy_markdown,
      when: () =>
        stores.tab.active_tab?.kind === "note" &&
        (!copy_markdown.when || copy_markdown.when()),
    });
}
