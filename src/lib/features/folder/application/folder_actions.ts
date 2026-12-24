import { follow_moved_paths } from "$lib/features/assistant";
import { tick } from "svelte";
import { SvelteMap, SvelteSet } from "svelte/reactivity";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { SIDEBAR_VIEWS } from "$lib/app/sidebar_views";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import {
  batch_clear_folder_filetree_state,
  clear_folder_filetree_state,
  inject_linked_source_folders,
  load_folder,
  load_linked_source_folder,
  remove_expanded_paths,
  remap_expanded_paths,
  remap_focused_path,
  remap_ui_paths_after_move,
  set_pagination,
  should_load_folder,
  transform_filetree_paths,
} from "$lib/features/folder/application/filetree_action_helpers";
import { is_linked_note_path } from "$lib/shared/types/note";
import { map_with_concurrency } from "$lib/shared/utils/concurrent";
import {
  ancestor_folder_paths,
  build_folder_path_from_name,
  close_create_dialog,
  close_rename_dialog,
  folder_name_from_path,
  group_by_depth,
  is_valid_folder_name,
  parse_reveal_note_path,
} from "$lib/features/folder/application/folder_action_helpers";
import {
  close_replace_targets,
  delete_batch_with_undo,
  delete_with_undo,
  flush_dirty_buffers_under,
  settle_replace_targets,
} from "$lib/features/folder/application/deleted_item_undo";
import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import { PAGE_SIZE } from "$lib/shared/constants/pagination";
import type {
  FolderLoadState,
  FolderPaginationState,
  MoveConflictPolicy,
  MoveItem,
  MoveItemResult,
} from "$lib/shared/types/filetree";
import { is_draft_note_path, type TrashDeleteResult } from "$lib/features/note";
import { is_note_file } from "$lib/features/document";
import { tab_file_path } from "$lib/features/tab";
import { create_logger } from "$lib/shared/utils/logger";
import {
  entry_name_error,
  note_name_from_path,
  parent_folder_path,
} from "$lib/shared/utils/path";
import {
  get_invalid_drop_reason,
  items_outside_folder,
  move_target_error,
  top_level_items,
} from "$lib/features/folder/domain/filetree";
import {
  classify_external_files,
  format_external_import_summary,
  uniquify_note_path,
} from "$lib/features/folder/domain/external_import";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type {
  EditorSettings,
  FileTreeMode,
} from "$lib/shared/types/editor_settings";

const log = create_logger("folder_actions");

type FileTreeSelectionPayload = {
  path: string;
  ordered_paths: string[];
  range_excluded_paths: string[];
  shift_key: boolean;
  additive_key: boolean;
};

type MoveItemsPayload = {
  items: MoveItem[];
  target_folder: string;
  on_conflict: MoveConflictPolicy;
};

type UndoMovePayload = {
  vault_id: string;
  moves: { item: MoveItem; origin_folder: string }[];
};

const UNDO_MOVE_TOAST_DURATION_MS = 10_000;

function describe_items(paths: string[]): string {
  const [first] = paths;
  return first && paths.length === 1
    ? note_name_from_path(first)
    : `${String(paths.length)} items`;
}

type ToggleStarSelectionPayload = {
  paths: string[];
  all_starred: boolean;
};

function parse_filetree_selection_payload(
  payload: unknown,
): FileTreeSelectionPayload | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const path = typeof record.path === "string" ? record.path : "";
  if (!path) {
    return null;
  }
  const string_list = (value: unknown) =>
    Array.isArray(value)
      ? value.filter((item): item is string => typeof item === "string")
      : [];
  return {
    path,
    ordered_paths: string_list(record.ordered_paths),
    range_excluded_paths: string_list(record.range_excluded_paths),
    shift_key: Boolean(record.shift_key),
    additive_key: Boolean(record.additive_key),
  };
}

function parse_move_items_payload(payload: unknown): MoveItemsPayload | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const raw_items = Array.isArray(record.items) ? record.items : [];
  const items: MoveItem[] = raw_items
    .filter(
      (entry): entry is { path: string; is_folder: boolean } =>
        Boolean(entry) &&
        typeof entry === "object" &&
        "path" in entry &&
        "is_folder" in entry,
    )
    .map((entry) => ({
      path: entry.path,
      is_folder: entry.is_folder,
    }));
  if (items.length === 0) {
    return null;
  }
  return {
    items,
    target_folder:
      typeof record.target_folder === "string" ? record.target_folder : "",
    on_conflict: record.overwrite ? "replace" : "fail",
  };
}

const EXTERNAL_IMPORT_OP_KEY = "filetree.import_external";

type ExternalImportCounts = {
  imported: number;
  skipped: number;
};

type ImportExternalFilesPayload = {
  files: File[];
  target_folder: string;
};

function parse_import_external_files_payload(
  payload: unknown,
): ImportExternalFilesPayload | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const files = Array.isArray(record.files)
    ? record.files.filter(
        (entry): entry is File => entry instanceof File && entry.name !== "",
      )
    : [];
  if (files.length === 0) {
    return null;
  }
  return {
    files,
    target_folder:
      typeof record.target_folder === "string" ? record.target_folder : "",
  };
}

function parse_toggle_star_selection_payload(
  payload: unknown,
): ToggleStarSelectionPayload | null {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  const record = payload as Record<string, unknown>;
  const paths = Array.isArray(record.paths)
    ? record.paths.filter((path): path is string => typeof path === "string")
    : [];
  if (paths.length === 0) {
    return null;
  }
  return {
    paths,
    all_starred: Boolean(record.all_starred),
  };
}

export function register_folder_actions(input: ActionRegistrationInput) {
  const { registry, stores, services } = input;
  const loading_more = new Map<string, Promise<void>>();
  // The folder service moves the open files together with their tabs. A second
  // follow would take a file that the user opened at the old path meanwhile.
  const input_after_folder_service: ActionRegistrationInput = { ...input };
  delete input_after_folder_service.on_files_moved;
  if (input.repair_boards_after_moves) {
    input_after_folder_service.on_files_moved = input.repair_boards_after_moves;
  }
  let latest_reveal = 0;

  function close_move_conflict_dialog() {
    stores.ui.filetree_move_conflict_dialog = {
      open: false,
      target_folder: "",
      items: [],
      conflicts: [],
    };
  }

  function to_conflict_entry({ path, new_path, error }: MoveItemResult) {
    return { path, new_path, error: error ?? "target already exists" };
  }

  function open_refused_moves_dialog(
    items: MoveItem[],
    target_folder: string,
    conflicts: ReturnType<typeof to_conflict_entry>[],
  ) {
    const refused_paths = new Set(conflicts.map((entry) => entry.path));
    stores.ui.filetree_move_conflict_dialog = {
      open: true,
      target_folder,
      items: items.filter((item) => refused_paths.has(item.path)),
      conflicts,
    };
  }

  async function execute_move_items(
    items: MoveItem[],
    target_folder: string,
    on_conflict: MoveConflictPolicy,
  ): Promise<void> {
    const invalid_reason = get_invalid_drop_reason(items, target_folder);
    if (invalid_reason) {
      log.warn("Invalid drop target", { target_folder, invalid_reason });
      return;
    }

    const moving_paths = new Set(items.map((item) => item.path.toLowerCase()));
    const preview = services.folder.build_move_preview(items, target_folder);
    const conflict_entries = preview
      .filter((item) => {
        if (moving_paths.has(item.new_path.toLowerCase())) {
          return false;
        }
        if (item.is_folder) {
          return stores.notes.folder_paths.some(
            (folder_path) =>
              folder_path.toLowerCase() === item.new_path.toLowerCase(),
          );
        }
        return stores.notes.notes.some(
          (note) => note.path.toLowerCase() === item.new_path.toLowerCase(),
        );
      })
      .map((item) => ({
        path: item.path,
        new_path: item.new_path,
        error: "target already exists",
      }));

    if (conflict_entries.length > 0 && on_conflict === "fail") {
      stores.ui.filetree_move_conflict_dialog = {
        open: true,
        target_folder,
        items,
        conflicts: conflict_entries,
      };
      return;
    }

    const results = await run_move(items, target_folder, on_conflict);
    if (!results) return;

    close_move_conflict_dialog();
    const conflicts = results.filter((entry) => entry.target_exists);
    if (conflicts.length > 0) {
      open_refused_moves_dialog(
        items,
        target_folder,
        conflicts.map(to_conflict_entry),
      );
    }
    report_failed_moves(results.filter((entry) => !entry.target_exists));
    announce_moved_items(items, target_folder, results);
  }

  async function run_move(
    items: MoveItem[],
    target_folder: string,
    on_conflict: MoveConflictPolicy,
  ): Promise<MoveItemResult[] | null> {
    const moving_paths = new Set(items.map((item) => item.path.toLowerCase()));
    const replace_paths =
      on_conflict === "replace"
        ? [
            ...new Set(
              services.folder
                .build_move_preview(items, target_folder)
                .map((item) => services.folder.find_stored_path(item.new_path)),
            ),
          ].filter((path) => !moving_paths.has(path.toLowerCase()))
        : [];
    for (const path of [...items.map((item) => item.path), ...replace_paths]) {
      const flush_failure = await flush_dirty_buffers_under(input, path);
      if (flush_failure) {
        toast_error(
          `Couldn't move ${folder_name_from_path(path)}`,
          flush_failure,
          {
            description: `${flush_failure}. The unsaved changes could not be saved, so nothing was moved.`,
          },
        );
        return null;
      }
    }

    const replace_targets = await close_replace_targets(input, replace_paths);
    const vault_id = stores.vault.vault?.id;
    const result = await services.folder.move_items(
      items,
      target_folder,
      on_conflict,
    );
    if (result.status !== "success") {
      await settle_replace_targets(input, replace_targets, []);
      if (result.status === "failed") {
        toast_error("Couldn't move the items", result.error);
      }
      return null;
    }

    follow_moved_paths(
      input_after_folder_service,
      vault_id,
      result.results
        .filter((move_result) => move_result.success)
        .map(({ path, new_path }) => ({ from: path, to: new_path })),
    );
    stores.vault.bump_generation();

    const paths_to_clear = new Set<string>();
    for (const move_result of result.results) {
      const item = items.find((entry) => entry.path === move_result.path);
      if (!item || !move_result.success) {
        continue;
      }

      remap_ui_paths_after_move(
        input,
        move_result.path,
        move_result.new_path,
        item.is_folder,
      );

      if (item.is_folder) {
        paths_to_clear.add(move_result.path);
        paths_to_clear.add(move_result.new_path);
      }
      paths_to_clear.add(parent_folder_path(move_result.path));
      paths_to_clear.add(parent_folder_path(move_result.new_path));
    }

    if (paths_to_clear.size > 0) {
      batch_clear_folder_filetree_state(input, paths_to_clear);
    }

    stores.ui.clear_selected_items();
    await settle_replace_targets(input, replace_targets, result.results);
    return result.results;
  }

  // A replaced target has its own Undo. An item that got a new name cannot go
  // back under its old name with a move.
  function announce_moved_items(
    items: MoveItem[],
    target_folder: string,
    results: MoveItemResult[],
  ) {
    const vault_id = stores.vault.vault?.id;
    const moves = results.flatMap((result) => {
      const item = items.find((entry) => entry.path === result.path);
      const is_reversible =
        result.success &&
        !result.replaced_trash_id &&
        folder_name_from_path(result.path) ===
          folder_name_from_path(result.new_path);
      return item && is_reversible
        ? [
            {
              item: { path: result.new_path, is_folder: item.is_folder },
              origin_folder: parent_folder_path(result.path),
            },
          ]
        : [];
    });
    if (!vault_id || moves.length === 0) return;

    const payload: UndoMovePayload = { vault_id, moves };
    const label = describe_items(moves.map(({ item }) => item.path));
    const destination = target_folder
      ? folder_name_from_path(target_folder)
      : "the vault root";
    toast(`Moved ${label} to ${destination}`, {
      duration: UNDO_MOVE_TOAST_DURATION_MS,
      action: {
        label: "Undo",
        onClick: () => {
          void registry.execute(ACTION_IDS.filetree_undo_move, payload);
        },
      },
    });
  }

  async function undo_move({ vault_id, moves }: UndoMovePayload) {
    const items_by_origin = new Map<string, MoveItem[]>();
    for (const { item, origin_folder } of moves) {
      const items = items_by_origin.get(origin_folder) ?? [];
      items_by_origin.set(origin_folder, [...items, item]);
    }

    const restored: string[] = [];
    for (const [origin_folder, items] of items_by_origin) {
      if (stores.vault.vault?.id !== vault_id) {
        toast.error("Couldn't undo the move because another vault is open");
        return;
      }
      const results = (await run_move(items, origin_folder, "fail")) ?? [];
      report_failed_moves(results);
      restored.push(
        ...results
          .filter((result) => result.success)
          .map((result) => result.new_path),
      );
    }
    if (restored.length > 0) {
      toast.success(`Moved ${describe_items(restored)} back`);
    }
  }

  // The dialog can list fewer conflicts than the disk has. The other items move
  // first and replace nothing, so Replace applies only to targets that the user
  // saw in the dialog.
  async function replace_listed_conflicts() {
    const { items, target_folder, conflicts } =
      stores.ui.filetree_move_conflict_dialog;
    const listed_paths = new Set(conflicts.map((entry) => entry.path));
    const listed = items.filter((item) => listed_paths.has(item.path));
    const unlisted = items.filter((item) => !listed_paths.has(item.path));

    if (unlisted.length > 0) {
      const results = await run_move(unlisted, target_folder, "fail");
      if (!results) return;
      report_failed_moves(results.filter((entry) => !entry.target_exists));
      announce_moved_items(unlisted, target_folder, results);
      if (results.some((result) => !result.success)) {
        const refused = results.filter((entry) => entry.target_exists);
        open_refused_moves_dialog([...listed, ...unlisted], target_folder, [
          ...conflicts,
          ...refused.map(to_conflict_entry),
        ]);
        return;
      }
    }
    await execute_move_items(listed, target_folder, "replace");
  }

  function report_failed_moves(results: MoveItemResult[]) {
    for (const { path, success, error } of results) {
      if (success) continue;
      const message = error ?? "Unknown error";
      toast_error(`Couldn't move ${folder_name_from_path(path)}`, message);
    }
  }

  async function delete_folder_with_undo(folder_path: string) {
    const is_deleted = await delete_with_undo(
      input,
      { path: folder_path, label: folder_name_from_path(folder_path) },
      () => services.folder.delete_folder(folder_path),
    );
    if (is_deleted) forget_deleted_folder(folder_path);
  }

  async function run_item_delete({
    path,
    is_folder,
  }: MoveItem): Promise<TrashDeleteResult> {
    if (is_folder) {
      const result = await services.folder.delete_folder(path);
      if (result.status === "deleted") forget_deleted_folder(path);
      return result;
    }
    if (!is_note_file(path)) return services.note.trash_file(path);
    const note = await services.note.find_note(as_note_path(path));
    return note
      ? services.note.delete_note(note)
      : { status: "failed", error: "The note no longer exists" };
  }

  async function delete_items(items: MoveItem[]) {
    await delete_batch_with_undo(
      input,
      top_level_items(items).map((item) => ({
        target: { path: item.path, label: note_name_from_path(item.path) },
        run_delete: () => run_item_delete(item),
      })),
    );
    stores.ui.clear_selected_items();
  }

  function open_file_item(): MoveItem[] {
    const tab = stores.tab.focused_tab;
    const path = tab && tab_file_path(tab);
    return path && !is_draft_note_path(path)
      ? [{ path, is_folder: false }]
      : [];
  }

  function open_move_dialog(items: MoveItem[]) {
    if (items.length === 0) return;
    stores.ui.move_items_dialog = {
      open: true,
      items: top_level_items(items),
      target_folder: "",
    };
    const vault_id = stores.vault.vault?.id;
    if (!vault_id) return;
    services.note
      .list_all_folders(vault_id)
      .then((folder_paths) => {
        if (stores.vault.vault?.id === vault_id) {
          stores.notes.set_folder_paths(folder_paths);
        }
      })
      .catch((error: unknown) => {
        log.warn("Folder list for the move failed", { error });
      });
  }

  function close_move_dialog() {
    stores.ui.move_items_dialog = { open: false, items: [], target_folder: "" };
  }

  async function confirm_move() {
    const { open, items, target_folder } = stores.ui.move_items_dialog;
    if (
      !open ||
      move_target_error(items, target_folder, stores.notes.folder_paths)
    ) {
      return;
    }
    close_move_dialog();
    await execute_move_items(
      items_outside_folder(items, target_folder),
      target_folder,
      "fail",
    );
  }

  function forget_deleted_folder(folder_path: string) {
    remove_expanded_paths(input, folder_path);

    const folder_prefix = `${folder_path}/`;
    void services.folder
      .remove_notes_by_prefix(folder_prefix)
      .catch((err: unknown) => {
        log.error("Background index cleanup failed", {
          folder_path,
          error: err,
        });
      });
  }

  function execute_rename_folder() {
    const folder_path = stores.ui.rename_folder_dialog.folder_path;
    const new_name = stores.ui.rename_folder_dialog.new_name.trim();
    if (!folder_path || !is_valid_folder_name(new_name)) {
      return;
    }
    if (stores.op.is_pending("folder.rename")) {
      return;
    }

    const parent = parent_folder_path(folder_path);
    const new_path = build_folder_path_from_name(parent, new_name);

    close_rename_dialog(input);
    void handle_folder_rename_async(folder_path, new_name, new_path, parent);
  }

  async function handle_folder_rename_async(
    folder_path: string,
    new_name: string,
    new_path: string,
    parent: string,
  ) {
    const result = await rename_folder_to(folder_path, new_path, parent);
    if (result.status === "failed") {
      stores.ui.rename_folder_dialog = {
        open: true,
        folder_path,
        new_name,
      };
    }
  }

  async function commit_inline_folder_rename() {
    const pending = stores.ui.inline_rename;
    if (!pending || pending.kind !== "folder") {
      return;
    }
    const error = entry_name_error(pending.draft);
    if (error) {
      pending.error = error;
      return;
    }
    if (stores.op.is_pending("folder.rename")) {
      return;
    }
    const parent = parent_folder_path(pending.path);
    const new_path = build_folder_path_from_name(parent, pending.draft.trim());
    const result = await rename_folder_to(pending.path, new_path, parent);
    if (result.status === "ok") {
      stores.ui.inline_rename = null;
    } else {
      pending.error = result.error ?? "Rename failed";
    }
  }

  async function rename_folder_to(
    folder_path: string,
    new_path: string,
    parent: string,
  ): Promise<{ status: "ok" | "failed" | "aborted"; error?: string }> {
    try {
      const flush_failure = await flush_dirty_buffers_under(input, folder_path);
      if (flush_failure) {
        toast_error(
          `Couldn't rename ${folder_name_from_path(folder_path)}`,
          flush_failure,
          {
            description: `${flush_failure}. The unsaved changes could not be saved, so nothing was renamed.`,
          },
        );
        return { status: "failed", error: flush_failure };
      }
      const vault_id = stores.vault.vault?.id;
      const result = await services.folder.rename_folder(folder_path, new_path);
      if (result.status !== "success") {
        return {
          status: "failed",
          ...(result.status === "failed" ? { error: result.error } : {}),
        };
      }

      follow_moved_paths(input_after_folder_service, vault_id, [
        { from: folder_path, to: new_path },
      ]);
      stores.vault.bump_generation();
      remap_expanded_paths(input, folder_path, new_path);
      remap_focused_path(input, folder_path, new_path);

      clear_folder_filetree_state(input, folder_path);
      clear_folder_filetree_state(input, new_path);
      clear_folder_filetree_state(input, parent);
      const new_parent = parent_folder_path(new_path);
      if (new_parent !== parent) {
        clear_folder_filetree_state(input, new_parent);
      }

      const old_prefix = `${folder_path}/`;
      const new_prefix = `${new_path}/`;
      void services.folder
        .rename_folder_index(old_prefix, new_prefix)
        .catch((err: unknown) => {
          log.error("Background index rename failed", {
            folder_path,
            error: err,
          });
        });
      return { status: "ok" };
    } catch (err) {
      log.error("Unexpected rename flow failure", { folder_path, error: err });
      return { status: "aborted", error: "Rename failed unexpectedly" };
    }
  }

  function register_create_actions() {
    registry.register({
      id: ACTION_IDS.folder_request_create,
      label: "Request Create Folder",
      execute: (parent_path: unknown) => {
        stores.ui.create_folder_dialog = {
          open: true,
          parent_path: String(parent_path),
          folder_name: "",
        };
        services.folder.reset_create_operation();
      },
    });

    registry.register({
      id: ACTION_IDS.folder_update_create_name,
      label: "Update Create Folder Name",
      execute: (name: unknown) => {
        stores.ui.create_folder_dialog.folder_name = String(name);
      },
    });

    registry.register({
      id: ACTION_IDS.folder_confirm_create,
      label: "Confirm Create Folder",
      execute: async () => {
        const { parent_path, folder_name } = stores.ui.create_folder_dialog;
        const result = await services.folder.create_folder(
          parent_path,
          folder_name,
        );
        if (result.status === "success") {
          clear_folder_filetree_state(input, parent_path);
          close_create_dialog(input);
        }
      },
    });

    registry.register({
      id: ACTION_IDS.folder_cancel_create,
      label: "Cancel Create Folder",
      execute: () => {
        close_create_dialog(input);
        services.folder.reset_create_operation();
      },
    });
  }

  function register_selection_actions() {
    registry.register({
      id: ACTION_IDS.filetree_select_item,
      label: "Select File Tree Item",
      execute: (payload: unknown) => {
        const parsed = parse_filetree_selection_payload(payload);
        if (!parsed) {
          return;
        }
        if (parsed.shift_key) {
          stores.ui.select_item_range(
            parsed.ordered_paths,
            parsed.path,
            parsed.range_excluded_paths,
          );
          return;
        }
        if (parsed.additive_key) {
          stores.ui.toggle_selected_item(parsed.path);
          return;
        }
        stores.ui.set_single_selected_item(parsed.path);
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_clear_selection,
      label: "Clear File Tree Selection",
      execute: () => {
        stores.ui.clear_selected_items();
      },
    });
  }

  function register_filter_actions() {
    registry.register({
      id: ACTION_IDS.filetree_start_filter,
      label: "Start File Tree Filter",
      execute: () => services.folder.load_indexed_paths(),
    });
  }

  function register_move_actions() {
    registry.register({
      id: ACTION_IDS.filetree_move_items,
      label: "Move File Tree Items",
      execute: async (payload: unknown) => {
        const parsed = parse_move_items_payload(payload);
        if (!parsed) {
          return;
        }
        await execute_move_items(
          parsed.items,
          parsed.target_folder,
          parsed.on_conflict,
        );
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_confirm_move_overwrite,
      label: "Confirm File Tree Move Overwrite",
      execute: async () => {
        if (!stores.ui.filetree_move_conflict_dialog.open) {
          return;
        }
        await replace_listed_conflicts();
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_request_move,
      label: "Move to Folder…",
      execute: (items: unknown) => {
        open_move_dialog(
          Array.isArray(items) ? (items as MoveItem[]) : open_file_item(),
        );
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_update_move_target,
      label: "Update Move Target",
      execute: (folder: unknown) => {
        stores.ui.move_items_dialog.target_folder = String(folder);
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_confirm_move,
      label: "Confirm Move",
      execute: confirm_move,
    });

    registry.register({
      id: ACTION_IDS.filetree_cancel_move,
      label: "Cancel Move",
      execute: close_move_dialog,
    });

    registry.register({
      id: ACTION_IDS.filetree_undo_move,
      label: "Undo Move",
      execute: async (payload: unknown) => {
        await undo_move(payload as UndoMovePayload);
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_keep_both_move_conflicts,
      label: "Keep Both in File Tree Move",
      execute: async () => {
        const dialog = stores.ui.filetree_move_conflict_dialog;
        if (!dialog.open) {
          return;
        }
        await execute_move_items(
          dialog.items,
          dialog.target_folder,
          "keep_both",
        );
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_skip_move_conflicts,
      label: "Skip File Tree Move Conflicts",
      execute: async () => {
        const dialog = stores.ui.filetree_move_conflict_dialog;
        if (!dialog.open) {
          return;
        }
        const blocked = new Set(
          dialog.conflicts.map((entry) => entry.path.toLowerCase()),
        );
        const items = dialog.items.filter(
          (entry) => !blocked.has(entry.path.toLowerCase()),
        );
        if (items.length === 0) {
          close_move_conflict_dialog();
          return;
        }
        await execute_move_items(items, dialog.target_folder, "fail");
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_cancel_move_conflicts,
      label: "Cancel File Tree Move Conflicts",
      execute: () => {
        close_move_conflict_dialog();
      },
    });
  }

  async function import_dropped_markdown(
    files: File[],
    target_folder: string,
  ): Promise<ExternalImportCounts> {
    let imported = 0;
    let skipped = 0;

    for (const file of files) {
      try {
        const note_path = uniquify_note_path(
          target_folder,
          file.name,
          stores.notes.notes.map((note) => note.path),
        );
        const result = await services.note.import_markdown_file(
          as_note_path(note_path),
          as_markdown_text(await file.text()),
        );
        if (result.status === "created") {
          imported += 1;
          continue;
        }
        skipped += 1;
        if (result.status === "failed") {
          log.warn("Markdown import failed", {
            name: file.name,
            error: result.error,
          });
        }
      } catch (error) {
        skipped += 1;
        log.warn("Markdown import failed", { name: file.name, error });
      }
    }

    return { imported, skipped };
  }

  async function import_dropped_assets(
    files: File[],
    target_folder: string,
  ): Promise<ExternalImportCounts> {
    let imported = 0;
    let skipped = 0;
    if (files.length === 0) {
      return { imported, skipped };
    }

    const anchor_note_path = as_note_path(
      target_folder ? `${target_folder}/import.md` : "import.md",
    );

    for (const file of files) {
      // Dropped OS directories surface as empty File entries with no mime.
      if (file.size === 0 && file.type === "") {
        skipped += 1;
        log.warn("Skipping unreadable dropped entry", { name: file.name });
        continue;
      }
      try {
        const buffer = await file.arrayBuffer();
        const result = await services.note.save_pasted_image(
          anchor_note_path,
          {
            bytes: new Uint8Array(buffer),
            mime_type: file.type || "application/octet-stream",
            file_name: file.name,
          },
          {
            custom_filename: file.name,
            target_folder,
            save_to_target_folder: true,
          },
        );
        if (result.status === "saved") {
          imported += 1;
          continue;
        }
        skipped += 1;
        if (result.status === "failed") {
          log.warn("Asset import failed", {
            name: file.name,
            error: result.error,
          });
        }
      } catch (error) {
        skipped += 1;
        log.warn("Asset import failed", { name: file.name, error });
      }
    }

    return { imported, skipped };
  }

  async function execute_import_external_files(
    files: File[],
    target_folder: string,
  ) {
    const { markdown_files, asset_files } = classify_external_files(files);
    stores.op.start(EXTERNAL_IMPORT_OP_KEY, Date.now());

    const markdown = await import_dropped_markdown(
      markdown_files,
      target_folder,
    );
    const assets = await import_dropped_assets(asset_files, target_folder);

    if (markdown.imported > 0 || assets.imported > 0) {
      batch_clear_folder_filetree_state(input, [target_folder]);
    }

    const counts: ExternalImportCounts = {
      imported: markdown.imported + assets.imported,
      skipped: markdown.skipped + assets.skipped,
    };
    if (counts.imported === 0) {
      stores.op.fail(
        EXTERNAL_IMPORT_OP_KEY,
        `${String(counts.skipped)} dropped file(s) could not be imported`,
      );
      return;
    }
    stores.op.succeed(
      EXTERNAL_IMPORT_OP_KEY,
      format_external_import_summary(counts),
    );
  }

  function register_external_import_actions() {
    registry.register({
      id: ACTION_IDS.filetree_import_external_files,
      label: "Import Dropped Files",
      execute: async (payload: unknown) => {
        const parsed = parse_import_external_files_payload(payload);
        if (!parsed) {
          return;
        }
        await execute_import_external_files(parsed.files, parsed.target_folder);
      },
    });
  }

  async function fetch_next_page(folder_path: string) {
    const pagination = stores.ui.filetree.pagination.get(folder_path);
    if (!pagination || pagination.loaded_count >= pagination.total_count) {
      return;
    }

    set_pagination(input, folder_path, {
      ...pagination,
      load_state: "loading",
      error_message: null,
    });

    const generation = stores.vault.generation;
    const show_hidden = stores.ui.editor_settings.show_hidden_files;
    const result = await services.folder.load_folder_page(
      folder_path,
      pagination.loaded_count,
      generation,
      show_hidden,
    );
    if (result.status === "loaded") {
      set_pagination(input, folder_path, {
        loaded_count: Math.min(
          pagination.loaded_count + PAGE_SIZE,
          result.total_count,
        ),
        total_count: result.total_count,
        load_state: "idle",
        error_message: null,
      });
    } else if (result.status === "failed") {
      set_pagination(input, folder_path, {
        ...pagination,
        load_state: "error",
        error_message: result.error,
      });
    } else {
      set_pagination(input, folder_path, {
        ...pagination,
        load_state: "idle",
        error_message: null,
      });
    }
  }

  function load_more(folder_path: string): Promise<void> {
    const running = loading_more.get(folder_path);
    if (running) return running;
    const request = fetch_next_page(folder_path).finally(() => {
      loading_more.delete(folder_path);
    });
    loading_more.set(folder_path, request);
    return request;
  }

  function reveal_target_path(note_input: unknown): string {
    if (note_input !== undefined) {
      return parse_reveal_note_path(note_input).trim();
    }
    const open_path = stores.editor.open_note?.meta.path;
    return open_path && !is_draft_note_path(open_path) ? open_path : "";
  }

  function is_path_loaded(path: string): boolean {
    return (
      stores.notes.folder_paths.includes(path) ||
      stores.notes.notes.some((note) => note.path === path) ||
      stores.notes.files.some((file) => file.path === path)
    );
  }

  async function load_pages_until(folder_path: string, child_path: string) {
    while (!is_path_loaded(child_path)) {
      const loaded_count = () =>
        stores.ui.filetree.pagination.get(folder_path)?.loaded_count;
      const before = loaded_count();
      await load_more(folder_path);
      if (loaded_count() === before) return;
    }
  }

  async function load_path_in_tree(note_path: string) {
    const folders = ancestor_folder_paths(note_path);
    const path_below = (index: number) => folders[index] ?? note_path;

    await load_pages_until("", path_below(0));
    for (const [index, folder_path] of folders.entries()) {
      if (!is_linked_note_path(folder_path)) {
        await load_folder(input, folder_path);
      } else if (
        folder_path !== "@linked" &&
        should_load_folder(stores.ui.filetree.load_states.get(folder_path))
      ) {
        await load_linked_source_folder(input, folder_path);
      }
      await load_pages_until(folder_path, path_below(index + 1));
    }
  }

  // A folder that its parent does not list can also be on a page of the parent
  // that is not loaded.
  function is_missing_in_parent(path: string): boolean {
    const parent = parent_folder_path(path);
    const { load_states, pagination } = stores.ui.filetree;
    const page = pagination.get(parent);
    const lists_all_children =
      load_states.get(parent) === "loaded" &&
      (!page || page.loaded_count >= page.total_count);
    return lists_all_children && !stores.notes.folder_paths.includes(path);
  }

  function register_navigation_actions() {
    registry.register({
      id: ACTION_IDS.folder_toggle,
      label: "Toggle Folder",
      execute: async (path: unknown) => {
        const folder_path = String(path);
        const expanded_paths = new SvelteSet(stores.ui.filetree.expanded_paths);

        if (expanded_paths.has(folder_path)) {
          expanded_paths.delete(folder_path);
          stores.ui.filetree = {
            ...stores.ui.filetree,
            expanded_paths,
          };
          return;
        }

        expanded_paths.add(folder_path);
        stores.ui.filetree = {
          ...stores.ui.filetree,
          expanded_paths,
        };

        if (is_linked_note_path(folder_path) && folder_path !== "@linked") {
          await load_linked_source_folder(input, folder_path);
        } else if (folder_path !== "@linked") {
          await load_folder(input, folder_path);
        }
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_reveal_note,
      label: "Reveal Note In File Tree",
      execute: async (note_input: unknown) => {
        const note_path = reveal_target_path(note_input);
        if (!note_path) {
          return;
        }

        latest_reveal += 1;
        const reveal = latest_reveal;
        const vault_id = stores.vault.vault?.id;
        stores.ui.set_filetree_revealed_note_path("");
        await load_path_in_tree(note_path);
        // The tree scrolls when the revealed path changes, so a second reveal of
        // the same note needs a render with no revealed path.
        await tick();
        if (reveal !== latest_reveal || stores.vault.vault?.id !== vault_id) {
          return;
        }

        const expanded_paths = new SvelteSet(stores.ui.filetree.expanded_paths);
        for (const folder_path of ancestor_folder_paths(note_path)) {
          expanded_paths.add(folder_path);
        }

        stores.ui.filetree = {
          ...stores.ui.filetree,
          expanded_paths,
        };

        const folder = parent_folder_path(note_path);
        stores.ui.set_selected_folder_path(folder);
        stores.ui.set_filetree_revealed_note_path(note_path);
        stores.ui.show_view(SIDEBAR_VIEWS.explorer);

        const mode = stores.ui.editor_settings.file_tree_mode;
        if (mode === "recents" || mode === "bases") {
          await registry.execute(ACTION_IDS.filetree_set_mode, "tree");
        }
      },
    });

    const folder_note_target = (folder_input: unknown) => {
      const folder_path = String(folder_input ?? "").trim();
      const base_name = folder_path.split("/").pop();
      if (!folder_path || !base_name) return null;
      const note_path = `${folder_path}/${base_name}.md`;
      return {
        folder_path,
        note_path,
        exists: stores.notes.notes.some((n) => n.path === note_path),
      };
    };

    registry.register({
      id: ACTION_IDS.filetree_open_folder_note,
      label: "Open Folder Note",
      execute: async (folder_input: unknown) => {
        const target = folder_note_target(folder_input);
        if (!target || !target.exists) return;
        // Open the landing note on expand only, never on collapse. Both call
        // sites (tree select, drill-down enter) mutate expanded_paths before
        // dispatching this, so the post-toggle state distinguishes the two.
        if (!stores.ui.filetree.expanded_paths.has(target.folder_path)) return;
        await registry.execute(ACTION_IDS.note_open, {
          note_path: target.note_path,
          cleanup_if_missing: true,
        });
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_create_or_open_folder_note,
      label: "Create or Open Folder Note",
      execute: async (folder_input: unknown) => {
        const target = folder_note_target(folder_input);
        if (!target) return;
        await registry.execute(ACTION_IDS.note_open, target.note_path);
        if (!target.exists) {
          await registry.execute(ACTION_IDS.note_add_frontmatter);
        }
      },
    });

    const persist_file_tree_mode = async (mode: FileTreeMode) => {
      const updated: EditorSettings = {
        ...stores.ui.editor_settings,
        file_tree_mode: mode,
      };
      const result = await services.settings.save_settings(updated);
      if (result.status === "success") {
        stores.ui.set_editor_settings(updated);
      }
    };

    registry.register({
      id: ACTION_IDS.filetree_toggle_mode,
      label: "Toggle File Tree Mode",
      execute: async () => {
        const cycle: FileTreeMode[] = ["tree", "drilldown", "recents", "bases"];
        const current = stores.ui.editor_settings.file_tree_mode ?? "tree";
        const next =
          cycle[(cycle.indexOf(current) + 1) % cycle.length] ?? "tree";
        await persist_file_tree_mode(next);
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_set_mode,
      label: "Set File Tree Mode",
      execute: async (mode_input: unknown) => {
        await persist_file_tree_mode(mode_input as FileTreeMode);
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_reveal_folder,
      label: "Reveal Folder In File Tree",
      execute: async (folder_input: unknown) => {
        const folder_path = String(folder_input ?? "").trim();

        const expanded_paths = new SvelteSet(stores.ui.filetree.expanded_paths);
        const segments = folder_path.split("/").filter(Boolean);
        for (let i = 0; i < segments.length; i += 1) {
          expanded_paths.add(segments.slice(0, i + 1).join("/"));
        }

        stores.ui.filetree = {
          ...stores.ui.filetree,
          expanded_paths,
        };

        stores.ui.set_selected_folder_path(folder_path);
        stores.ui.set_filetree_revealed_note_path("");
        stores.ui.show_view(SIDEBAR_VIEWS.explorer);

        if (folder_path && !is_linked_note_path(folder_path)) {
          await load_folder(input, folder_path);
        }
      },
    });

    registry.register({
      id: ACTION_IDS.folder_load_more,
      label: "Load More Folder Contents",
      execute: async (path: unknown) => {
        await load_more(String(path));
      },
    });

    registry.register({
      id: ACTION_IDS.folder_retry_load,
      label: "Retry Folder Load",
      execute: async (path: unknown) => {
        await load_folder(input, String(path));
      },
    });

    registry.register({
      id: ACTION_IDS.folder_collapse_all,
      label: "Collapse All Folders",
      execute: () => {
        stores.ui.filetree = {
          ...stores.ui.filetree,
          expanded_paths: new SvelteSet<string>(),
        };
      },
    });

    registry.register({
      id: ACTION_IDS.folder_refresh_tree,
      label: "Refresh File Tree",
      execute: async () => {
        await services.folder.clear_folder_cache();
        const vault_id = stores.vault.vault?.id;
        const is_same_vault = () => stores.vault.vault?.id === vault_id;
        stores.vault.bump_generation();

        const current_filetree = stores.ui.filetree;
        const loaded_paths = new Set<string>([""]);
        for (const [path, state] of current_filetree.load_states) {
          if (state === "loaded" || state === "error") {
            loaded_paths.add(path);
          }
        }
        for (const path of current_filetree.expanded_paths) {
          loaded_paths.add(path);
        }

        stores.ui.filetree = {
          expanded_paths: new SvelteSet(current_filetree.expanded_paths),
          load_states: new SvelteMap<string, FolderLoadState>(),
          error_messages: new SvelteMap<string, string>(),
          pagination: new SvelteMap<string, FolderPaginationState>(),
        };

        // The visible entries stay until their folder loads again, so the rows
        // and the keyboard focus stay in the tree. No folder load can remove a
        // stale entry whose folder is not loaded again.
        stores.notes.retain_entries((path) =>
          ancestor_folder_paths(path).every((folder) =>
            loaded_paths.has(folder),
          ),
        );

        await load_folder(input, "");
        if (!is_same_vault()) return;
        if (input.stores.ui.editor_settings.file_tree_show_linked_sources) {
          await inject_linked_source_folders(input);
        }
        const non_root = Array.from(loaded_paths).filter(
          (path) => path !== "" && !is_linked_note_path(path),
        );
        const gone = new Set<string>();
        for (const folders of group_by_depth(non_root)) {
          await map_with_concurrency(folders, 5, async (path) => {
            if (!is_same_vault()) return;
            if (
              gone.has(parent_folder_path(path)) ||
              is_missing_in_parent(path)
            ) {
              gone.add(path);
              return;
            }
            await load_folder(input, path);
          });
        }
        if (!is_same_vault()) return;
        // One reload per source: it loads the source's whole subtree, so an
        // expanded subfolder would otherwise re-query the same documents.
        const linked_sources = new Set(
          Array.from(loaded_paths)
            .filter(
              (path) =>
                is_linked_note_path(path) && path !== "@linked" && path !== "",
            )
            .map((path) => path.split("/").slice(0, 2).join("/")),
        );
        await map_with_concurrency(Array.from(linked_sources), 5, (path) =>
          load_linked_source_folder(input, path),
        );

        const fresh_folder_paths = new Set(stores.notes.folder_paths);
        transform_filetree_paths(input, (path) =>
          path === "" || fresh_folder_paths.has(path) ? path : null,
        );
      },
    });
  }

  function register_delete_actions() {
    registry.register({
      id: ACTION_IDS.folder_request_delete,
      label: "Request Delete Folder",
      execute: async (folder_path: unknown) => {
        await delete_folder_with_undo(String(folder_path));
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_delete_items,
      label: "Delete File Tree Items",
      execute: async (items: unknown) => {
        await delete_items(items as MoveItem[]);
      },
    });
  }

  function register_rename_actions() {
    registry.register({
      id: ACTION_IDS.folder_request_rename,
      label: "Request Rename Folder",
      execute: (folder_path: unknown) => {
        const path = String(folder_path);
        stores.ui.rename_folder_dialog = {
          open: true,
          folder_path: path,
          new_name: folder_name_from_path(path),
        };
        services.folder.reset_rename_operation();
      },
    });

    registry.register({
      id: ACTION_IDS.folder_update_rename_name,
      label: "Update Rename Folder Name",
      execute: (name: unknown) => {
        stores.ui.rename_folder_dialog.new_name = String(name);
      },
    });

    registry.register({
      id: ACTION_IDS.folder_confirm_rename,
      label: "Confirm Rename Folder",
      execute: execute_rename_folder,
    });

    registry.register({
      id: ACTION_IDS.file_start_inline_rename,
      label: "Start Inline Rename",
      execute: (kind: unknown, path: unknown, draft: unknown) => {
        stores.ui.inline_rename = {
          kind: kind === "folder" ? "folder" : "note",
          path: String(path),
          draft: String(draft),
          error: null,
        };
      },
    });

    registry.register({
      id: ACTION_IDS.file_update_inline_rename,
      label: "Update Inline Rename",
      execute: (draft: unknown) => {
        if (!stores.ui.inline_rename) return;
        stores.ui.inline_rename.draft = String(draft);
        stores.ui.inline_rename.error = null;
      },
    });

    registry.register({
      id: ACTION_IDS.file_cancel_inline_rename,
      label: "Cancel Inline Rename",
      execute: () => {
        stores.ui.inline_rename = null;
      },
    });

    registry.register({
      id: ACTION_IDS.folder_commit_inline_rename,
      label: "Commit Inline Rename Folder",
      execute: commit_inline_folder_rename,
    });

    registry.register({
      id: ACTION_IDS.folder_cancel_rename,
      label: "Cancel Rename Folder",
      execute: () => {
        close_rename_dialog(input);
        services.folder.reset_rename_operation();
      },
    });

    registry.register({
      id: ACTION_IDS.folder_retry_rename,
      label: "Retry Rename Folder",
      execute: execute_rename_folder,
    });
  }

  function register_star_actions() {
    registry.register({
      id: ACTION_IDS.folder_toggle_star,
      label: "Toggle Star",
      execute: (folder_path: unknown) => {
        const path = String(folder_path);
        if (!path) {
          return;
        }
        stores.notes.toggle_star_path(path);
      },
    });

    registry.register({
      id: ACTION_IDS.filetree_toggle_star_selection,
      label: "Toggle Star (Selection)",
      execute: (payload: unknown) => {
        const parsed = parse_toggle_star_selection_payload(payload);
        if (!parsed) {
          return;
        }

        for (const path of parsed.paths) {
          const is_currently_starred = stores.notes.is_starred_path(path);
          if (parsed.all_starred && is_currently_starred) {
            stores.notes.toggle_star_path(path);
          } else if (!parsed.all_starred && !is_currently_starred) {
            stores.notes.toggle_star_path(path);
          }
        }
      },
    });
  }

  register_create_actions();
  register_selection_actions();
  register_filter_actions();
  register_move_actions();
  register_external_import_actions();
  register_navigation_actions();
  register_delete_actions();
  register_rename_actions();
  register_star_actions();
}
