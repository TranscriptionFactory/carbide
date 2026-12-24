import type {
  NoteService,
  NotesPort,
  NotesStore,
  TrashDeleteResult,
} from "$lib/features/note";
import type { WorkspaceIndexPort } from "$lib/features/search";
import type { VaultStore } from "$lib/features/vault";
import type { EditorStore } from "$lib/features/editor";
import type { OpStore } from "$lib/app";
import type { TabStore } from "$lib/features/tab";
import type {
  FolderLoadResult,
  FolderMoveResult,
  FolderMutationResult,
} from "$lib/features/folder/types/folder_service_result";
import type { MoveConflictPolicy, MoveItem } from "$lib/shared/types/filetree";
import { PAGE_SIZE } from "$lib/shared/constants/pagination";
import { is_linked_note_path } from "$lib/shared/types/note";
import { error_message } from "$lib/shared/utils/error_message";
import {
  is_path_same_or_descendant,
  paths_equal_ignore_case,
  type PathMove,
} from "$lib/shared/utils/path";
import { create_logger } from "$lib/shared/utils/logger";
import { move_destination_path } from "$lib/features/folder/domain/filetree";
import { as_note_path, type VaultId } from "$lib/shared/types/ids";
import {
  run_link_repair_operation,
  type LinkRepairService,
} from "$lib/features/links";

const log = create_logger("folder_service");
type MoveItemResult = Awaited<ReturnType<NotesPort["move_items"]>>[number];

export class FolderService {
  constructor(
    private readonly notes_port: NotesPort,
    private readonly index_port: WorkspaceIndexPort,
    private readonly vault_store: VaultStore,
    private readonly notes_store: NotesStore,
    private readonly editor_store: EditorStore,
    private readonly tab_store: TabStore,
    private readonly op_store: OpStore,
    private readonly now_ms: () => number,
    private readonly link_repair: LinkRepairService | null = null,
    private readonly watcher_service?: {
      suppress_tree_refresh(): void;
      resume_tree_refresh(): void;
      begin_move(path: string): void;
      end_move(path: string): void;
    } | null,
    private readonly open_editors?: Pick<
      NoteService,
      "repath_open_notes" | "during_move"
    > | null,
    private readonly follow_open_files: (
      moves: readonly PathMove[],
    ) => void = () => {},
  ) {}

  private get_active_vault_id(): VaultId | null {
    return this.vault_store.vault?.id ?? null;
  }

  private is_stale_generation(expected_generation: number): boolean {
    return expected_generation !== this.vault_store.generation;
  }

  private start_operation(operation_key: string): void {
    this.op_store.start(operation_key, this.now_ms());
  }

  private succeed_operation(operation_key: string): void {
    this.op_store.succeed(operation_key);
  }

  private fail_operation(
    operation_key: string,
    log_message: string,
    error: unknown,
    details?: Record<string, unknown>,
  ): string {
    const message = error_message(error);
    log.error(
      log_message,
      details ? { ...details, error: message } : { error: message },
    );
    this.op_store.fail(operation_key, message);
    return message;
  }

  private async run_link_repair(
    vault_id: VaultId,
    path_map: Map<string, string>,
  ): Promise<void> {
    await run_link_repair_operation({
      link_repair: this.link_repair,
      vault_id,
      path_map,
      on_start: (message) => {
        this.start_operation("links.repair");
        this.op_store.set_pending_message("links.repair", message);
      },
      on_progress: (message) => {
        this.op_store.set_pending_message("links.repair", message);
      },
      on_success: (message) => {
        this.op_store.succeed("links.repair", message);
      },
      on_failed: (message) => {
        this.op_store.fail("links.repair", message);
      },
      on_error: (error) =>
        this.fail_operation("links.repair", "Link repair failed", error),
    });
  }

  private build_note_path_map_for_prefix_move(
    old_prefix: string,
    new_prefix: string,
    note_paths: string[],
  ): Map<string, string> {
    const path_map = new Map<string, string>();
    for (const note_path of note_paths) {
      if (!note_path.startsWith(old_prefix)) {
        continue;
      }
      path_map.set(
        note_path,
        `${new_prefix}${note_path.slice(old_prefix.length)}`,
      );
    }
    return path_map;
  }

  private async list_indexed_notes_of_folders(
    vault_id: VaultId,
    items: MoveItem[],
  ): Promise<Map<string, string[]>> {
    const folders = items.filter((item) => item.is_folder);
    return new Map(
      await Promise.all(
        folders.map(
          async ({ path }) =>
            [
              path,
              await this.index_port.list_note_paths_by_prefix(
                vault_id,
                `${path}/`,
              ),
            ] as const,
        ),
      ),
    );
  }

  private build_move_path_map(
    results: MoveItemResult[],
    items_by_path: Map<string, MoveItem>,
    notes_by_folder: Map<string, string[]>,
  ): Map<string, string> {
    const path_map = new Map<string, string>();

    for (const result of results) {
      if (!result.success) {
        continue;
      }

      const moved_item = items_by_path.get(result.path);
      if (!moved_item) {
        continue;
      }

      if (!moved_item.is_folder) {
        path_map.set(result.path, result.new_path);
        continue;
      }

      const folder_path_map = this.build_note_path_map_for_prefix_move(
        `${result.path}/`,
        `${result.new_path}/`,
        notes_by_folder.get(result.path) ?? [],
      );
      for (const [old_note_path, new_note_path] of folder_path_map) {
        path_map.set(old_note_path, new_note_path);
      }
    }

    return path_map;
  }

  // On a file system that ignores case, a moved item can replace an entry whose
  // name differs in case. The stores hold the name of that entry.
  find_stored_path(path: string): string {
    const stored_paths = [
      ...this.notes_store.notes.map((note) => note.path),
      ...this.notes_store.folder_paths,
    ];
    if (stored_paths.includes(path)) return path;
    return (
      stored_paths.find((stored) => paths_equal_ignore_case(stored, path)) ??
      path
    );
  }

  // The files are already in their new place, so an index error must not stop
  // the store update or hide the results of the move.
  private async update_index_after_move(
    path: string,
    update: Promise<void>,
  ): Promise<void> {
    try {
      await update;
    } catch (error) {
      log.error("Index update after move failed", {
        path,
        error: error_message(error),
      });
    }
  }

  private async remove_replaced_target(
    vault_id: VaultId,
    path: string,
    is_folder: boolean,
  ): Promise<void> {
    const open_path = this.editor_store.open_note?.meta.path;
    if (open_path && is_path_same_or_descendant(open_path, path)) {
      this.editor_store.clear_open_note();
    }
    if (is_folder) {
      this.notes_store.remove_folder(path);
      this.notes_store.remove_recent_notes_by_prefix(`${path}/`);
      await this.update_index_after_move(
        path,
        this.index_port.remove_notes_by_prefix(vault_id, `${path}/`),
      );
      return;
    }
    const note_path = as_note_path(path);
    this.notes_store.remove_note(note_path);
    this.notes_store.remove_recent_note(note_path);
    await this.update_index_after_move(
      path,
      this.index_port.remove_note(vault_id, note_path),
    );
  }

  // A viewer with no tab at its path is removed, so the open files change in the
  // same step as the tabs, and before them. After a vault change, the tabs
  // and the lists hold the files of the other vault.
  private show_moves(
    vault_id: VaultId,
    moves: { item: MoveItem; new_path: string }[],
  ): void {
    if (this.get_active_vault_id() !== vault_id) return;
    this.follow_open_files(
      moves.map(({ item, new_path }) => ({ from: item.path, to: new_path })),
    );
    for (const { item, new_path } of moves) {
      this.show_new_path(item, new_path);
    }
  }

  private readonly is_stored_path = (path: string) =>
    this.notes_store.holds_path(path);

  private show_new_path(item: MoveItem, new_path: string): void {
    if (item.is_folder) {
      this.apply_folder_rename(item.path, new_path);
      this.tab_store.update_tab_path_prefix(
        `${item.path}/`,
        `${new_path}/`,
        this.is_stored_path,
      );
      return;
    }

    const old_note_path = as_note_path(item.path);
    const new_note_path = as_note_path(new_path);
    this.notes_store.rename_note(old_note_path, new_note_path);
    this.open_editors?.repath_open_notes({
      old_path: old_note_path,
      new_path: new_note_path,
    });

    this.notes_store.repath_recent_note(old_note_path, new_note_path);

    this.tab_store.update_tab_path(
      old_note_path,
      new_note_path,
      undefined,
      this.is_stored_path,
    );
  }

  // For a move that a tool of an agent made. The tool also repairs the links and
  // the index.
  follow_move(item: MoveItem, new_path: string): void {
    const vault_id = this.get_active_vault_id();
    if (vault_id) this.show_moves(vault_id, [{ item, new_path }]);
  }

  private async apply_move_result_index(
    vault_id: VaultId,
    item: MoveItem,
    result: MoveItemResult,
  ): Promise<void> {
    if (item.is_folder) {
      await this.index_port.rename_folder_paths(
        vault_id,
        `${result.path}/`,
        `${result.new_path}/`,
      );
      return;
    }

    const old_note_path = as_note_path(result.path);
    const new_note_path = as_note_path(result.new_path);
    await this.index_port.rename_note_path(
      vault_id,
      old_note_path,
      new_note_path,
    );
  }

  private async load_folder_slice(
    path: string,
    offset: number,
    expected_generation: number,
    apply_contents: (
      path: string,
      contents: Awaited<ReturnType<NotesPort["list_folder_contents"]>>,
    ) => void,
    show_hidden_files: boolean = false,
  ): Promise<FolderLoadResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      return { status: "skipped" };
    }

    if (this.is_stale_generation(expected_generation)) {
      return { status: "stale" };
    }

    try {
      const contents = await this.notes_port.list_folder_contents(
        vault_id,
        path,
        offset,
        PAGE_SIZE,
        show_hidden_files,
      );

      if (this.is_stale_generation(expected_generation)) {
        return { status: "stale" };
      }

      apply_contents(path, contents);
      return {
        status: "loaded",
        total_count: contents.total_count,
        has_more: contents.has_more,
      };
    } catch (error) {
      if (this.is_stale_generation(expected_generation)) {
        return { status: "stale" };
      }

      const message = error_message(error);
      log.error("Load folder contents failed", {
        path,
        error: message,
        offset,
      });
      return {
        status: "failed",
        error: message,
      };
    }
  }

  async create_folder(
    parent_path: string,
    folder_name: string,
  ): Promise<FolderMutationResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      return { status: "skipped" };
    }

    const trimmed_name = folder_name.trim();
    if (!trimmed_name) {
      return { status: "skipped" };
    }

    this.start_operation("folder.create");

    try {
      await this.notes_port.create_folder(vault_id, parent_path, trimmed_name);
      const new_folder_path = parent_path
        ? `${parent_path}/${trimmed_name}`
        : trimmed_name;
      this.notes_store.add_folder_path(new_folder_path);
      this.succeed_operation("folder.create");
      return { status: "success" };
    } catch (error) {
      const message = this.fail_operation(
        "folder.create",
        "Create folder failed",
        error,
      );
      return {
        status: "failed",
        error: message,
      };
    }
  }

  async delete_folder(folder_path: string): Promise<TrashDeleteResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || !folder_path) {
      return { status: "skipped" };
    }

    this.start_operation("folder.delete");

    try {
      const folder_prefix = `${folder_path}/`;
      const contains_open_note =
        this.editor_store.open_note?.meta.path.startsWith(folder_prefix) ??
        false;

      const trashed = await this.notes_port.delete_folder(
        vault_id,
        folder_path,
      );
      await this.index_port.remove_notes_by_prefix(vault_id, folder_prefix);

      const removed = this.notes_store.capture_subtree(folder_path);
      this.notes_store.remove_folder(folder_path);
      this.notes_store.remove_recent_notes_by_prefix(folder_prefix);

      if (contains_open_note) {
        this.editor_store.clear_open_note();
      }

      this.succeed_operation("folder.delete");
      return { status: "deleted", trash_id: trashed.trash_id, removed };
    } catch (error) {
      const message = this.fail_operation(
        "folder.delete",
        "Delete folder failed",
        error,
      );
      return {
        status: "failed",
        error: message,
      };
    }
  }

  // The open notes get the new path before the move counts as finished, so a
  // save that waited for it writes to the new path.
  private during_move<T>(paths: string[], move: () => Promise<T>): Promise<T> {
    return this.open_editors?.during_move(paths, move) ?? move();
  }

  async rename_folder(
    folder_path: string,
    new_path: string,
  ): Promise<FolderMutationResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || !folder_path || !new_path) {
      return { status: "skipped" };
    }

    this.start_operation("folder.rename");

    this.watcher_service?.suppress_tree_refresh();
    try {
      const path_map = this.build_note_path_map_for_prefix_move(
        `${folder_path}/`,
        `${new_path}/`,
        await this.index_port.list_note_paths_by_prefix(
          vault_id,
          `${folder_path}/`,
        ),
      );

      await this.during_move([folder_path], async () => {
        await this.notes_port.rename_folder(vault_id, folder_path, new_path);
        this.show_moves(vault_id, [
          { item: { path: folder_path, is_folder: true }, new_path },
        ]);
      });

      await this.run_link_repair(vault_id, path_map);

      this.succeed_operation("folder.rename");
      return { status: "success" };
    } catch (error) {
      const message = this.fail_operation(
        "folder.rename",
        "Rename folder failed",
        error,
      );
      return {
        status: "failed",
        error: message,
      };
    } finally {
      this.watcher_service?.resume_tree_refresh();
    }
  }

  private repath_notes_of_folder(folder_path: string, new_path: string): void {
    this.open_editors?.repath_open_notes({
      old_prefix: `${folder_path}/`,
      new_prefix: `${new_path}/`,
    });
  }

  private async move_files(
    vault_id: VaultId,
    items: MoveItem[],
    target_folder: string,
    on_conflict: MoveConflictPolicy,
  ): Promise<MoveItemResult[]> {
    for (const { path } of items) this.watcher_service?.begin_move(path);
    try {
      return await this.notes_port.move_items(
        vault_id,
        items,
        target_folder,
        on_conflict,
      );
    } finally {
      for (const { path } of items) this.watcher_service?.end_move(path);
    }
  }

  async move_items(
    items: MoveItem[],
    target_folder: string,
    on_conflict: MoveConflictPolicy,
  ): Promise<FolderMoveResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || items.length === 0) {
      return { status: "skipped" };
    }

    this.start_operation("folder.move");

    this.watcher_service?.suppress_tree_refresh();
    try {
      // The watcher can take the old paths out of the index after the move.
      const notes_by_folder = await this.list_indexed_notes_of_folders(
        vault_id,
        items,
      );
      const items_by_path = new Map(
        items.map((item) => [item.path, item] as const),
      );
      const target_removals: Promise<void>[] = [];
      const results = await this.during_move(
        items.map(({ path }) => path),
        async () => {
          const moved = await this.move_files(
            vault_id,
            items,
            target_folder,
            on_conflict,
          );
          for (const result of moved) {
            if (!result.replaced_trash_id) continue;
            target_removals.push(
              this.remove_replaced_target(
                vault_id,
                this.find_stored_path(result.new_path),
                items_by_path.get(result.path)?.is_folder ?? false,
              ),
            );
          }
          this.show_moves(
            vault_id,
            moved.flatMap(({ path, new_path, success }) => {
              const item = items_by_path.get(path);
              return item && success ? [{ item, new_path }] : [];
            }),
          );
          return moved;
        },
      );

      await Promise.all(target_removals);
      const path_map = this.build_move_path_map(
        results,
        items_by_path,
        notes_by_folder,
      );

      await this.run_link_repair(vault_id, path_map);

      const index_promises: Promise<void>[] = [];
      for (const result of results) {
        if (!result.success) continue;
        const item = items_by_path.get(result.path);
        if (!item) continue;
        index_promises.push(
          this.update_index_after_move(
            result.new_path,
            this.apply_move_result_index(vault_id, item, result),
          ),
        );
      }
      await Promise.all(index_promises);

      this.succeed_operation("folder.move");
      return { status: "success", results };
    } catch (error) {
      const message = this.fail_operation(
        "folder.move",
        "Move items failed",
        error,
        { target_folder },
      );
      return {
        status: "failed",
        error: message,
      };
    } finally {
      this.watcher_service?.resume_tree_refresh();
    }
  }

  apply_folder_rename(folder_path: string, new_path: string): void {
    this.notes_store.rename_folder(folder_path, new_path);
    this.repath_notes_of_folder(folder_path, new_path);
    this.notes_store.update_recent_note_path_prefix(
      `${folder_path}/`,
      `${new_path}/`,
    );
  }

  async load_folder(
    path: string,
    expected_generation: number,
    show_hidden_files: boolean = false,
  ): Promise<FolderLoadResult> {
    return this.load_folder_slice(
      path,
      0,
      expected_generation,
      (folder_path, contents) => {
        this.notes_store.merge_folder_contents(folder_path, contents);
      },
      show_hidden_files,
    );
  }

  async load_indexed_paths(): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    try {
      const paths = await this.index_port.list_note_paths_by_prefix(
        vault_id,
        "",
      );
      if (this.get_active_vault_id() !== vault_id) return;
      this.notes_store.set_indexed_paths(
        paths.filter((path) => !is_linked_note_path(path)),
      );
    } catch (error) {
      log.warn("List of the indexed files failed", {
        error: error_message(error),
      });
    }
  }

  async clear_folder_cache(): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    try {
      await this.notes_port.clear_folder_cache(vault_id);
    } catch (error) {
      log.warn("Failed to clear folder cache", {
        error: error_message(error),
      });
    }
  }

  async load_folder_page(
    path: string,
    offset: number,
    expected_generation: number,
    show_hidden_files: boolean = false,
  ): Promise<FolderLoadResult> {
    return this.load_folder_slice(
      path,
      offset,
      expected_generation,
      (folder_path, contents) => {
        this.notes_store.append_folder_page(folder_path, contents);
      },
      show_hidden_files,
    );
  }

  reset_create_operation() {
    this.op_store.reset("folder.create");
  }

  reset_rename_operation() {
    this.op_store.reset("folder.rename");
  }

  async remove_notes_by_prefix(folder_prefix: string): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    await this.index_port.remove_notes_by_prefix(vault_id, folder_prefix);
  }

  async rename_folder_index(
    old_prefix: string,
    new_prefix: string,
  ): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    await this.index_port.rename_folder_paths(vault_id, old_prefix, new_prefix);
  }

  build_move_preview(items: MoveItem[], target_folder: string) {
    return items.map((item) => ({
      ...item,
      new_path: move_destination_path(item.path, target_folder),
    }));
  }
}
