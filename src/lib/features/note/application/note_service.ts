import type { NotesPort } from "$lib/features/note/ports";
import type { WorkspaceIndexPort } from "$lib/features/search";
import {
  as_markdown_text,
  as_note_path,
  type MarkdownText,
  type NotePath,
  type AssetPath,
  type NoteId,
  type VaultId,
} from "$lib/shared/types/ids";
import type { NoteDoc, NoteMeta } from "$lib/shared/types/note";
import type { VaultStore } from "$lib/features/vault";
import type {
  DeletedItem,
  NotesStore,
} from "$lib/features/note/state/note_store.svelte";
import type { EditorStore } from "$lib/features/editor";
import type { OpStore } from "$lib/app";
import type { AssetsPort } from "$lib/features/note/ports";
import type {
  DeletedItemRestoreResult,
  TrashDeleteResult,
  TrashedEntriesDeleteResult,
  NoteOpenResult,
  NoteRenameResult,
  NoteSaveResult,
} from "$lib/features/note/types/note_service_result";
import { error_message } from "$lib/shared/utils/error_message";
import {
  create_untitled_open_note,
  is_draft_note_path,
  replace_untitled_title,
} from "$lib/features/note/domain/ensure_open_note";
import {
  is_path_same_or_descendant,
  normalize_path_key,
  note_name_from_path,
  parent_folder_path,
  paths_equal_ignore_case,
} from "$lib/shared/utils/path";
import { resolve_existing_note_path } from "$lib/features/note/domain/note_lookup";
import { note_path_exists } from "$lib/features/note/domain/note_path_exists";
import { relocate_removed_subtree } from "$lib/features/note/domain/relocate_removed_subtree";
import {
  run_link_repair_operation,
  type LinkRepairService,
} from "$lib/features/links";
import type { EditorService } from "$lib/features/editor";
import type {
  NotePlace,
  SecondaryEditorManager,
  TabStore,
} from "$lib/features/tab";
import type { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import type { DiagnosticsStore } from "$lib/features/diagnostics";
import {
  to_open_note_state,
  type PastedImagePayload,
} from "$lib/shared/types/editor";
import { create_write_queue } from "$lib/shared/utils/write_queue";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("note_service");

type OpenNoteOptions = {
  cleanup_if_missing?: boolean;
  force_reload?: boolean;
};

type OpenEditorNote = NonNullable<EditorStore["open_note"]>;
type SaveTarget = "active" | "primary" | "secondary";
// raw: write the buffer bytes as they are, with no format-on-save and no
// index update, for flushes that must not wait on either.
export type SaveNoteOptions = { raw?: boolean };
type SaveSession = {
  target: Exclude<SaveTarget, "active">;
  editor_store: EditorStore;
  editor_service: EditorService;
};

// A formatter slower than this shouldn't hold a save; the save proceeds
// unformatted and formatting retries on the next save.
const FORMAT_ON_SAVE_TIMEOUT_MS = 2_000;

function is_under(path: string, ancestor: string): boolean {
  return is_path_same_or_descendant(
    normalize_path_key(path),
    normalize_path_key(ancestor),
  );
}

// on_applied fires only when the formatted text was actually adopted by the
// editor — a timed-out or superseded format result must leave no trace.
export type FormatOnSaveHook = {
  format: (
    path: NotePath,
    markdown: MarkdownText,
  ) => Promise<MarkdownText | null>;
  on_applied?: (path: NotePath, markdown: MarkdownText) => void;
};

type SavePlan =
  | { kind: "save_existing"; open_note: OpenEditorNote }
  | {
      kind: "save_untitled";
      open_note: OpenEditorNote;
      target_path: NotePath;
      overwrite: boolean;
    };

type PathWork = { paths: string[]; finished: Promise<void> };

type SavePlanDecision =
  | { status: "skipped" }
  | { status: "conflict" }
  | { status: "ready"; plan: SavePlan };

export class NoteService {
  private readonly enqueue_write = create_write_queue();
  private readonly moves = new Set<PathWork>();
  private readonly writes = new Set<PathWork>();
  private readonly names_of_drafts = new Map<NotePath, string>();
  private open_abort: AbortController | null = null;
  private readonly latest_reloads = new Map<NotePath, symbol>();
  private active_save_count = 0;
  private pending_save_error: string | null = null;

  constructor(
    private readonly notes_port: NotesPort,
    private readonly index_port: WorkspaceIndexPort,
    private readonly assets_port: AssetsPort,
    private readonly vault_store: VaultStore,
    private readonly notes_store: NotesStore,
    private readonly editor_store: EditorStore,
    private readonly op_store: OpStore,
    private readonly editor_service: EditorService,
    private readonly now_ms: () => number,
    private readonly link_repair: LinkRepairService | null = null,
    private readonly on_file_written?: (
      path: string,
      detail?: {
        mtime_ms?: number;
        kind?: "change" | "removal" | "move_start" | "move_end";
      },
    ) => void,
    private readonly secondary_editor_manager?: SecondaryEditorManager,
    private readonly parsed_note_cache?: ParsedNoteCache,
    private readonly diagnostics_store?: DiagnosticsStore,
    private readonly format_on_save?: FormatOnSaveHook,
    private readonly tab_store?: TabStore,
  ) {}

  async read_authoritative_markdown(
    note_path: NotePath,
  ): Promise<MarkdownText | null> {
    const primary = this.editor_store.open_note;
    if (primary?.meta.path === note_path) {
      return this.editor_service.get_live_markdown();
    }
    const secondary = this.secondary_editor_manager?.get_open_note();
    if (secondary?.meta.path === note_path) {
      return (
        this.secondary_editor_manager?.get_editor()?.get_live_markdown() ?? null
      );
    }
    const tab = this.tab_store?.find_tab_by_path(note_path);
    const cached = tab ? this.tab_store?.get_cached_note(tab.id) : null;
    if (cached) return cached.markdown;
    const vault_id = this.vault_store.active_vault_id;
    if (!vault_id) return null;
    return (await this.notes_port.read_note(vault_id, note_path)).markdown;
  }

  async commit_authoritative_markdown(
    note_path: NotePath,
    expected: MarkdownText,
    updated: MarkdownText,
  ): Promise<boolean> {
    const primary = this.editor_store.open_note;
    if (primary?.meta.path === note_path) {
      if (this.editor_service.get_live_markdown() !== expected) return false;
      this.editor_service.sync_visual_from_markdown_undoable(updated);
      this.editor_store.set_markdown(primary.meta.id, updated);
      this.editor_service.sync_source_from_markdown(updated);
      this.editor_store.set_dirty(primary.meta.id, true);
      return (await this.save_note(null, false, "primary")).status === "saved";
    }

    const secondary = this.secondary_editor_manager?.get_open_note();
    const secondary_editor = this.secondary_editor_manager?.get_editor();
    const secondary_store = this.secondary_editor_manager?.get_editor_store();
    if (
      secondary?.meta.path === note_path &&
      secondary_editor &&
      secondary_store
    ) {
      if (secondary_editor.get_live_markdown() !== expected) return false;
      secondary_editor.sync_visual_from_markdown_undoable(updated);
      secondary_store.set_markdown(secondary.meta.id, updated);
      secondary_store.set_dirty(secondary.meta.id, true);
      return (
        (await this.save_note(null, false, "secondary")).status === "saved"
      );
    }

    const tab = this.tab_store?.find_tab_by_path(note_path);
    const cached = tab ? this.tab_store?.get_cached_note(tab.id) : null;
    if (tab && cached) {
      if (cached.markdown !== expected) return false;
      this.tab_store?.set_cached_note(tab.id, {
        ...cached,
        markdown: updated,
        is_dirty: true,
      });
      this.tab_store?.set_dirty(tab.id, true);
      if (cached.is_dirty) return true;
      const new_mtime = await this.write_note_content(
        note_path,
        updated,
        cached.meta.mtime_ms,
      );
      if (new_mtime === null) return false;
      this.tab_store?.set_cached_note(tab.id, {
        ...cached,
        markdown: updated,
        is_dirty: false,
        meta: { ...cached.meta, mtime_ms: new_mtime },
      });
      this.tab_store?.set_dirty(tab.id, false);
      return true;
    }

    const vault_id = this.vault_store.active_vault_id;
    if (!vault_id) return false;
    let committed = false;
    await this.enqueue_write(`note.block-link:${note_path}`, async () => {
      const doc = await this.notes_port.read_note(vault_id, note_path);
      if (doc.markdown !== expected) return;
      this.on_file_written?.(note_path);
      const result = await this.notes_port.write_and_index_note(
        vault_id,
        note_path,
        updated,
        doc.meta.mtime_ms,
      );
      this.on_file_written?.(note_path, { mtime_ms: result.new_mtime });
      this.notes_store.update_note_after_save(
        note_path,
        result.blurb,
        result.color ?? undefined,
        result.icon ?? undefined,
      );
      committed = true;
    });
    return committed;
  }

  // The notes store lists only the folders that the tree loaded.
  async find_note(note_path: NotePath): Promise<NoteMeta | null> {
    const loaded = this.notes_store.notes.find(
      (note) => note.path === note_path,
    );
    if (loaded) return loaded;
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return null;
    try {
      return (await this.notes_port.read_note(vault_id, note_path)).meta;
    } catch (error) {
      if (!this.is_not_found_error(error)) {
        log.warn("Note lookup failed", {
          note_path,
          error: error_message(error),
        });
      }
      return null;
    }
  }

  async read_note(vault_id: VaultId, note_id: NoteId): Promise<NoteDoc> {
    return this.notes_port.read_note(vault_id, note_id);
  }

  async write_note_indexed(
    vault_id: VaultId,
    note_id: NoteId,
    markdown: MarkdownText,
  ) {
    const result = await this.notes_port.write_and_index_note(
      vault_id,
      note_id,
      markdown,
    );
    this.notes_store.update_note_after_save(
      note_id,
      result.blurb,
      result.color ?? undefined,
      result.icon ?? undefined,
    );
    return result;
  }

  async list_all_folders(vault_id: VaultId): Promise<string[]> {
    return this.notes_port.list_folders(vault_id);
  }

  clear_open_note() {
    this.editor_store.clear_open_note();
  }

  skip_mtime_guard(note_id: NoteId) {
    this.editor_store.update_mtime(note_id, 0);
    this.secondary_editor_manager?.get_editor_store()?.update_mtime(note_id, 0);
  }

  private get_active_vault_id(): VaultId | null {
    return this.vault_store.vault?.id ?? null;
  }

  private async run_index_update(
    operation: () => Promise<void>,
  ): Promise<void> {
    if (!this.vault_store.is_vault_mode) {
      return;
    }
    await operation();
  }

  // Index writes queue behind the single DB writer (FTS, links, embeddings), so
  // a save or delete that awaits one holds its UI for seconds. The next
  // mtime-diff sync repairs a failed write.
  private run_index_update_in_background(
    label: string,
    operation: () => Promise<void>,
  ): void {
    void this.run_index_update(operation).catch((error: unknown) => {
      log.warn(`${label} failed`, { error: error_message(error) });
    });
  }

  private index_note_in_background(vault_id: VaultId, note_id: NoteId): void {
    this.run_index_update_in_background(
      `Index update for ${String(note_id)}`,
      () => this.index_port.upsert_note(vault_id, note_id),
    );
  }

  private start_operation(operation_key: string): void {
    this.op_store.start(operation_key, this.now_ms());
  }

  private succeed_operation(operation_key: string): void {
    this.op_store.succeed(operation_key);
  }

  private fail_operation(
    operation_key: string,
    log_label: string,
    error: unknown,
  ): string {
    const message = error_message(error);
    log.error(log_label, { error: message });
    this.op_store.fail(operation_key, message);
    return message;
  }

  private async run_link_repair(
    vault_id: VaultId,
    path_map: Map<string, string>,
  ): Promise<void> {
    if (!this.vault_store.is_vault_mode) {
      return;
    }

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

  private async read_or_create_note(
    vault_id: VaultId,
    path: NotePath,
  ): Promise<NoteDoc> {
    try {
      return await this.notes_port.read_note(vault_id, path);
    } catch (read_error) {
      if (!this.is_not_found_error(read_error)) {
        throw read_error;
      }

      try {
        this.on_file_written?.(path);
        const meta = await this.notes_port.create_note(
          vault_id,
          path,
          as_markdown_text(""),
        );
        await this.run_index_update(() =>
          this.index_port.upsert_note(vault_id, meta.id),
        );
        return { meta, markdown: as_markdown_text("") };
      } catch (create_error) {
        if (error_message(create_error).includes("note already exists")) {
          return await this.notes_port.read_note(vault_id, path);
        }
        throw create_error;
      }
    }
  }

  create_new_note(
    open_titles: string[],
    template?: string,
    folder?: string,
    title?: string,
  ) {
    const open_note = create_untitled_open_note({
      open_titles,
      now_ms: this.now_ms(),
      ...(template && { template }),
      ...(folder !== undefined && { folder }),
      ...(title !== undefined && { title }),
    });

    this.editor_store.set_open_note(open_note);
  }

  async open_note(
    note_path: string,
    create_if_missing: boolean = false,
    options?: OpenNoteOptions,
  ): Promise<NoteOpenResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      return { status: "skipped" };
    }

    if (options?.force_reload) {
      return this.reload_note(vault_id, as_note_path(note_path), options);
    }

    this.open_abort?.abort();
    const controller = new AbortController();
    this.open_abort = controller;

    const starting_tab_id = this.tab_store?.active_tab_id;
    const was_overtaken = () =>
      controller.signal.aborted ||
      this.tab_store?.active_tab_id !== starting_tab_id;

    const op_key = `note.open:${note_path}`;
    this.start_operation(op_key);
    let resolved_path: NotePath | null = null;

    try {
      resolved_path = this.resolve_open_note_path(note_path, create_if_missing);

      if (this.editor_store.open_note?.meta.id === resolved_path) {
        this.add_open_note_to_recent();
        this.succeed_operation(op_key);
        return this.open_note_result(resolved_path);
      }

      const doc = await this.read_note_for_open(
        vault_id,
        resolved_path,
        create_if_missing,
      );

      if (was_overtaken()) {
        return { status: "skipped" };
      }

      this.apply_opened_note(doc);
      this.succeed_operation(op_key);
      return this.open_note_result(resolved_path);
    } catch (error) {
      if (was_overtaken()) {
        return { status: "skipped" };
      }
      if (
        options?.cleanup_if_missing &&
        !create_if_missing &&
        resolved_path &&
        this.is_not_found_error(error)
      ) {
        await this.cleanup_missing_open_note(vault_id, resolved_path);
        this.succeed_operation(op_key);
        return { status: "not_found" };
      }

      const message = this.fail_operation(op_key, "Open note failed", error);
      return { status: "failed", error: message };
    }
  }

  // A reload shows new text of the note in the editor. It does not stop the open
  // of a different note, and it puts no other note in the editor.
  private async reload_note(
    vault_id: VaultId,
    note_path: NotePath,
    options: OpenNoteOptions,
  ): Promise<NoteOpenResult> {
    const reload = Symbol(note_path);
    this.latest_reloads.set(note_path, reload);
    const is_stale = () =>
      this.latest_reloads.get(note_path) !== reload ||
      this.get_active_vault_id() !== vault_id;
    const op_key = `note.open:${note_path}`;
    this.start_operation(op_key);
    const was_unsaved = this.is_unsaved_open_note(note_path);
    const had_tab = Boolean(this.tab_store?.active_tab_id);

    try {
      const doc = await this.notes_port.read_note(vault_id, note_path);
      if (is_stale()) return { status: "skipped" };
      const has_new_text = !was_unsaved && this.is_unsaved_open_note(note_path);
      const is_shown =
        !has_new_text && this.is_reload_shown(note_path, had_tab);
      if (has_new_text) this.tab_store?.mark_conflict(note_path);
      if (is_shown) {
        this.apply_opened_note(
          doc,
          `${doc.meta.id}:reload:${String(this.now_ms())}`,
        );
      }
      await this.run_index_update(() =>
        this.index_port.upsert_note(vault_id, note_path),
      );
      this.succeed_operation(op_key);
      return is_shown
        ? this.open_note_result(note_path)
        : { status: "skipped" };
    } catch (error) {
      if (is_stale()) return { status: "skipped" };
      if (options.cleanup_if_missing && this.is_not_found_error(error)) {
        await this.cleanup_missing_open_note(vault_id, note_path);
        this.succeed_operation(op_key);
        return { status: "not_found" };
      }
      const message = this.fail_operation(op_key, "Reload note failed", error);
      return { status: "failed", error: message };
    } finally {
      if (this.latest_reloads.get(note_path) === reload) {
        this.latest_reloads.delete(note_path);
      }
    }
  }

  private is_open_path(note_path: NotePath): boolean {
    const open_path = this.editor_store.open_note?.meta.path;
    return Boolean(open_path && paths_equal_ignore_case(open_path, note_path));
  }

  private is_unsaved_open_note(note_path: NotePath): boolean {
    return (
      this.is_open_path(note_path) &&
      this.editor_store.open_note?.is_dirty === true
    );
  }

  private is_reload_shown(note_path: NotePath, had_tab: boolean): boolean {
    if (this.is_open_path(note_path)) return true;
    const active_tab = this.tab_store?.active_tab;
    if (!active_tab) return !had_tab;
    return (
      active_tab.kind === "note" &&
      paths_equal_ignore_case(active_tab.note_path, note_path)
    );
  }

  async open_wiki_link(note_path: string): Promise<NoteOpenResult> {
    return this.open_note(note_path, true);
  }

  async save_pasted_image(
    note_path: NotePath,
    image: PastedImagePayload,
    options?: {
      custom_filename?: string;
      attachment_folder?: string;
      target_folder?: string;
      save_to_target_folder?: boolean;
    },
  ): Promise<
    | { status: "saved"; asset_path: AssetPath }
    | { status: "skipped" }
    | { status: "failed"; error: string }
  > {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      return { status: "skipped" };
    }

    this.start_operation("asset.write");

    try {
      const input: Parameters<AssetsPort["write_image_asset"]>[1] = {
        note_path,
        image,
      };
      if (options?.custom_filename) {
        input.custom_filename = options.custom_filename;
      }
      if (options?.attachment_folder) {
        input.attachment_folder = options.attachment_folder;
      }
      if (options?.target_folder) {
        input.target_folder = options.target_folder;
      }
      if (options?.save_to_target_folder) {
        input.save_to_target_folder = true;
      }
      const asset_path = await this.assets_port.write_image_asset(
        vault_id,
        input,
      );
      this.succeed_operation("asset.write");
      return {
        status: "saved",
        asset_path,
      };
    } catch (error) {
      const message = this.fail_operation(
        "asset.write",
        "Write image asset failed",
        error,
      );
      return {
        status: "failed",
        error: message,
      };
    }
  }

  async import_markdown_file(
    note_path: NotePath,
    markdown: MarkdownText,
  ): Promise<
    | { status: "created"; meta: NoteMeta }
    | { status: "skipped" }
    | { status: "failed"; error: string }
  > {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      return { status: "skipped" };
    }

    this.start_operation("note.import");
    try {
      this.on_file_written?.(note_path);
      const meta = await this.notes_port.create_note(
        vault_id,
        note_path,
        markdown,
      );
      await this.run_index_update(() =>
        this.index_port.upsert_note(vault_id, meta.id),
      );
      this.notes_store.add_note(meta);
      this.succeed_operation("note.import");
      return { status: "created", meta };
    } catch (error) {
      const message = this.fail_operation(
        "note.import",
        "Import markdown file failed",
        error,
      );
      return { status: "failed", error: message };
    }
  }

  async save_file_as(path: string): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    const target = await this.notes_port.pick_save_file_path(
      path.split("/").pop() ?? path,
    );
    if (!target) return;
    try {
      await this.notes_port.copy_file(vault_id, path, target, false);
    } catch (error) {
      if (!this.is_note_exists_error(error)) throw error;
      if (!(await this.notes_port.confirm_file_overwrite(target))) return;
      await this.notes_port.copy_file(vault_id, path, target, true);
    }
    this.on_file_written?.(target);
  }

  async duplicate_file(path: string): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    const slash = path.lastIndexOf("/");
    const dot = path.lastIndexOf(".");
    const split = dot > slash + 1 ? dot : path.length;
    for (let n = 1; n <= 1000; n++) {
      const target = `${path.slice(0, split)} copy${n === 1 ? "" : ` ${String(n)}`}${path.slice(split)}`;
      try {
        await this.notes_port.copy_file(vault_id, path, target, false);
        this.on_file_written?.(target);
        return;
      } catch (error) {
        if (!this.is_note_exists_error(error)) throw error;
      }
    }
    throw new Error("No available duplicate filename");
  }

  async rename_file(
    from: string,
    to: string,
    show_new_path: () => void = () => undefined,
  ): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    if (/\.md$/i.test(from))
      throw new Error("Use Rename Note for Markdown notes");
    if (/\.md$/i.test(to))
      throw new Error("Use Save As to create a Markdown copy");
    this.on_file_written?.(from, { kind: "removal" });
    this.on_file_written?.(to);
    await this.during_move([from], async () => {
      await this.notes_port.rename_note(
        vault_id,
        as_note_path(from),
        as_note_path(to),
      );
      show_new_path();
    });
    await this.update_index_after_rename(as_note_path(to), () =>
      this.index_port.rename_note_path(
        vault_id,
        as_note_path(from),
        as_note_path(to),
      ),
    );
  }

  async delete_file(path: string): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    if (/\.md$/i.test(path))
      throw new Error("Use Delete Note for Markdown notes");
    this.on_file_written?.(path, { kind: "removal" });
    await this.notes_port.delete_note(vault_id, as_note_path(path));
    await this.run_index_update(() =>
      this.index_port.remove_note(vault_id, as_note_path(path)),
    );
    this.notes_store.remove_recent_note(as_note_path(path));
  }

  async trash_file(path: string): Promise<TrashDeleteResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return { status: "skipped" };
    const file_path = as_note_path(path);
    try {
      const removed = this.notes_store.capture_subtree(path);
      this.on_file_written?.(path, { kind: "removal" });
      const { trash_id } = await this.notes_port.delete_note(
        vault_id,
        file_path,
      );
      this.run_index_update_in_background(`Index removal for ${path}`, () =>
        this.index_port.remove_note(vault_id, file_path),
      );
      this.notes_store.remove_recent_note(file_path);
      this.notes_store.forget_indexed_path(path);
      return { status: "deleted", trash_id, removed };
    } catch (error) {
      return { status: "failed", error: error_message(error) };
    }
  }

  async delete_note(note: NoteMeta): Promise<TrashDeleteResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      return { status: "skipped" };
    }

    this.start_operation("note.delete");

    try {
      this.on_file_written?.(note.path, { kind: "removal" });
      const trashed = await this.notes_port.delete_note(vault_id, note.id);
      this.run_index_update_in_background(
        `Index removal for ${String(note.id)}`,
        () => this.index_port.remove_note(vault_id, note.id),
      );

      const is_open_note = this.editor_store.open_note?.meta.id === note.id;
      const removed = this.notes_store.capture_subtree(note.path);
      this.notes_store.remove_note(note.id);
      this.notes_store.remove_recent_note(note.id);

      if (is_open_note) {
        this.editor_store.clear_open_note();
      }

      this.succeed_operation("note.delete");
      return { status: "deleted", trash_id: trashed.trash_id, removed };
    } catch (error) {
      const message = this.fail_operation(
        "note.delete",
        "Delete note failed",
        error,
      );
      return {
        status: "failed",
        error: message,
      };
    }
  }

  async restore_deleted_item(
    item: DeletedItem,
  ): Promise<DeletedItemRestoreResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      return { status: "skipped" };
    }

    this.start_operation("note.restore");

    try {
      const restored = await this.notes_port.restore_trashed_entry(
        vault_id,
        item.trash_id,
      );
      this.notes_store.restore_subtree(
        relocate_removed_subtree(item.removed, item.path, restored.path),
      );
      if (restored.is_dir) {
        this.notes_store.add_folder_path(restored.path);
      }
      this.run_index_update_in_background(
        `Index update for restored ${restored.path}`,
        () =>
          this.index_port.sync_index_paths(vault_id, restored.note_paths, []),
      );
      this.succeed_operation("note.restore");
      return { status: "restored", path: restored.path };
    } catch (error) {
      const message = this.fail_operation(
        "note.restore",
        "Restore deleted item failed",
        error,
      );
      return { status: "failed", error: message };
    }
  }

  async load_trash(): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;

    this.start_operation("note.trash_list");
    try {
      const entries = await this.notes_port.list_trash(vault_id);
      if (this.get_active_vault_id() === vault_id) {
        this.notes_store.set_trashed_entries(entries);
      }
      this.succeed_operation("note.trash_list");
    } catch (error) {
      this.fail_operation("note.trash_list", "List trash failed", error);
    }
  }

  async delete_trashed_entries(
    trash_ids: string[],
  ): Promise<TrashedEntriesDeleteResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return { status: "skipped" };

    this.start_operation("note.trash_delete");
    try {
      await this.notes_port.delete_trashed_entries(vault_id, trash_ids);
      for (const trash_id of trash_ids) {
        this.notes_store.take_deleted_item(trash_id);
      }
      this.succeed_operation("note.trash_delete");
      return { status: "deleted" };
    } catch (error) {
      const message = this.fail_operation(
        "note.trash_delete",
        "Delete from trash failed",
        error,
      );
      return { status: "failed", error: message };
    }
  }

  async purge_expired_trash(): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) return;
    try {
      const purged = await this.notes_port.purge_expired_trash(vault_id);
      if (purged > 0) {
        log.info("Purged expired trash entries", { purged });
      }
    } catch (error) {
      log.warn("Trash purge failed", { error: error_message(error) });
    }
  }

  private async track<T>(
    works: Set<PathWork>,
    paths: string[],
    running: Promise<T>,
  ): Promise<T> {
    const settled = () => undefined;
    const work = { paths, finished: running.then(settled, settled) };
    works.add(work);
    try {
      return await running;
    } finally {
      works.delete(work);
    }
  }

  // The file has its new path before the open note has it. A save in that time
  // would go to the old path, so it waits until the move ends. A write that runs
  // already ends first. The move must not wait for the index: that can take
  // minutes, and the save waits with it.
  async during_move<T>(paths: string[], move: () => Promise<T>): Promise<T> {
    const writes = [...this.writes].filter((write) =>
      paths.some((moved) => write.paths.some((path) => is_under(path, moved))),
    );
    const running =
      writes.length > 0
        ? Promise.all(writes.map(({ finished }) => finished)).then(move)
        : move();
    return this.track(this.moves, paths, running);
  }

  // For a file that is not a note. After a wait the caller has an old path, so
  // nothing is written and the result is false.
  async write_outside_move(
    path: string,
    write: () => Promise<void>,
  ): Promise<boolean> {
    const move = this.find_move_of(path);
    if (move) {
      await move.finished;
      return false;
    }
    await this.track(this.writes, [path], write());
    return true;
  }

  private find_move_of(path: string | undefined) {
    if (!path) return undefined;
    return [...this.moves].find(({ paths }) =>
      paths.some((moved) => is_under(path, moved)),
    );
  }

  private async wait_for_move(target: SaveSession["target"]): Promise<void> {
    const shown_note = () =>
      this.resolve_save_session(target)?.editor_store.open_note;
    const buffer_id = shown_note()?.buffer_id;
    let move = this.find_move_of(shown_note()?.meta.path);
    while (move) {
      await move.finished;
      if (shown_note()?.buffer_id !== buffer_id) {
        throw new Error("The note left the editor before it was saved");
      }
      move = this.find_move_of(shown_note()?.meta.path);
    }
  }

  async rename_note(
    note: NoteMeta,
    new_path: NotePath,
    overwrite: boolean,
  ): Promise<NoteRenameResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      return { status: "skipped" };
    }

    const target_exists = note_path_exists(
      this.notes_store.notes,
      new_path,
      note.path,
    );
    if (target_exists && !overwrite) {
      return { status: "conflict" };
    }

    this.start_operation("note.rename");

    try {
      let target_removal = Promise.resolve();
      await this.during_move([note.path], async () => {
        this.on_file_written?.(note.path, { kind: "move_start" });
        try {
          await this.rename_note_with_overwrite_if_needed(
            vault_id,
            note.path,
            new_path,
            overwrite,
            () => {
              target_removal = this.update_index_after_rename(new_path, () =>
                this.index_port.remove_note(vault_id, new_path),
              );
            },
          );
        } finally {
          this.on_file_written?.(note.path, { kind: "move_end" });
        }
        this.show_new_note_path(note, new_path);
      });

      await target_removal;
      await this.update_index_after_rename(new_path, () =>
        this.index_port.rename_note_path(vault_id, note.id, new_path),
      );
      const path_map = new Map([[note.id as string, new_path as string]]);
      await this.run_link_repair(vault_id, path_map);

      this.succeed_operation("note.rename");
      return { status: "renamed" };
    } catch (error) {
      if (this.is_note_exists_error(error)) {
        return { status: "conflict" };
      }
      const message = this.fail_operation(
        "note.rename",
        "Rename note failed",
        error,
      );
      return {
        status: "failed",
        error: message,
      };
    }
  }

  private show_new_note_path(note: NoteMeta, new_path: NotePath): void {
    this.notes_store.rename_note(note.path, new_path);
    this.notes_store.repath_recent_note(note.path, new_path);
    this.repath_open_notes({ old_path: note.path, new_path });
    this.tab_store?.update_tab_path(note.path, new_path, undefined, (path) =>
      this.notes_store.holds_path(path),
    );
  }

  // The file has its new name already, so an index error is no failure of the
  // rename.
  private async update_index_after_rename(
    path: NotePath,
    update: () => Promise<void>,
  ): Promise<void> {
    try {
      await this.run_index_update(update);
    } catch (error) {
      log.error("Index update after rename failed", {
        path: String(path),
        error: error_message(error),
      });
    }
  }

  repath_open_notes(
    repath:
      | { old_path: NotePath; new_path: NotePath }
      | { old_prefix: string; new_prefix: string },
  ): void {
    const repathed = (path: NotePath): NotePath | null => {
      if (!("old_prefix" in repath)) {
        return path === repath.old_path ? repath.new_path : null;
      }
      if (!path.startsWith(repath.old_prefix)) return null;
      return as_note_path(
        `${repath.new_prefix}${path.slice(repath.old_prefix.length)}`,
      );
    };
    for (const target of ["primary", "secondary"] as const) {
      const session = this.resolve_save_session(target);
      const path = session?.editor_store.open_note?.meta.path;
      const new_path = path ? repathed(path) : null;
      if (session && path && new_path) {
        session.editor_service.repath_open_note(path, new_path);
      }
    }
  }

  async save_note(
    target_path: NotePath | null,
    overwrite: boolean,
    target: SaveTarget = "active",
    options: SaveNoteOptions = {},
  ): Promise<NoteSaveResult> {
    // The focus can go to the other pane during a wait.
    const pane = this.resolve_save_session(target)?.target;
    if (!pane) return { status: "skipped" };
    if (this.moves.size > 0) {
      try {
        await this.wait_for_move(pane);
      } catch (error) {
        return { status: "failed", error: error_message(error) };
      }
    }

    const save_context = this.resolve_save_context(pane);
    if (!save_context) {
      return { status: "skipped" };
    }

    const plan_decision = this.resolve_save_plan(
      save_context.open_note,
      target_path,
      overwrite,
    );
    if (plan_decision.status === "skipped") {
      return { status: "skipped" };
    }
    if (plan_decision.status === "conflict") {
      return { status: "conflict" };
    }
    if (this.is_already_on_disk(plan_decision.plan)) {
      return {
        status: "saved",
        saved_path: as_note_path(plan_decision.plan.open_note.meta.path),
      };
    }

    this.begin_save_operation();

    try {
      this.name_untitled_note(save_context.session, plan_decision.plan);
      if (!options.raw) {
        await this.apply_format_on_save(
          save_context.session,
          plan_decision.plan,
        );
      }
      const written_markdown = await this.run_save_plan(
        save_context.vault_id,
        save_context.session,
        plan_decision.plan,
        options,
      );

      save_context.session.editor_service.mark_clean(
        written_markdown ?? undefined,
      );
      this.finish_save_operation(null);

      const saved_path = this.resolve_saved_path(
        plan_decision.plan.open_note,
        save_context.session,
      );
      if (save_context.session.target === "primary") {
        this.settle_tab_after_save(plan_decision.plan.open_note);
      }
      return {
        status: "saved",
        saved_path,
      };
    } catch (error) {
      if (this.is_disk_conflict_error(error)) {
        this.finish_save_operation(null);
        return { status: "conflict" };
      }
      if (
        plan_decision.plan.kind === "save_untitled" &&
        this.is_note_exists_error(error)
      ) {
        this.finish_save_operation(null);
        return { status: "conflict" };
      }
      const message = error_message(error);
      log.error("Save note failed", { error: message });
      this.finish_save_operation(message);
      return {
        status: "failed",
        error: message,
      };
    }
  }

  secondary_open_note(): OpenEditorNote | null {
    return this.secondary_editor_manager?.get_open_note() ?? null;
  }

  // A note stays in the editor while the file of the next note is read, so its
  // tab snapshot can be older than its text.
  keep_unsaved_open_note() {
    const note_path = this.editor_store.open_note?.meta.path;
    const tab =
      note_path && this.tab_store?.find_tab_in_pane("primary", note_path);
    if (!tab) return;
    this.keep_shown_position(tab.id);
    this.editor_service.flush();
    const latest_note = this.editor_store.open_note;
    if (!latest_note?.is_dirty) {
      this.tab_store?.clear_cached_note(tab.id);
      return;
    }
    this.tab_store?.set_cached_note(tab.id, latest_note);
    this.tab_store?.set_dirty(tab.id, true);
  }

  // Behind a tab of a different kind the editor is gone and has no position.
  private keep_shown_position(tab_id: string) {
    if (this.tab_store?.active_tab_id !== tab_id) return;
    if (!this.editor_service.is_mounted()) return;
    this.tab_store.set_snapshot(tab_id, this.editor_service.get_position());
  }

  // The editor holds the newest text while it shows the note. After the user left
  // the note, the tab can hold text that was typed during the save.
  private settle_tab_after_save(saved_note: OpenEditorNote) {
    const shown = this.editor_store.open_note;
    if (shown?.buffer_id !== saved_note.buffer_id) return;
    const tab = this.tab_store?.find_tab_in_pane("primary", shown.meta.path);
    if (!tab) return;
    this.tab_store?.clear_cached_note(tab.id);
    this.tab_store?.set_dirty(tab.id, shown.is_dirty);
  }

  flush_secondary_note() {
    this.secondary_editor_manager?.get_editor()?.flush();
  }

  scroll_secondary_to_place(note_path: NotePath, place: NotePlace) {
    this.secondary_editor_manager?.scroll_to_place(note_path, place);
  }

  private resolve_open_note_path(
    note_path: string,
    create_if_missing: boolean,
  ): NotePath {
    const resolved_existing = create_if_missing
      ? resolve_existing_note_path(this.notes_store.notes, note_path)
      : null;
    return as_note_path(resolved_existing ?? note_path);
  }

  private add_open_note_to_recent() {
    const open_meta = this.editor_store.open_note?.meta;
    if (!open_meta || is_draft_note_path(open_meta.path)) {
      return;
    }
    this.notes_store.add_recent_note(open_meta);
  }

  private async read_note_for_open(
    vault_id: VaultId,
    resolved_path: NotePath,
    create_if_missing: boolean,
  ): Promise<NoteDoc> {
    if (create_if_missing) {
      return await this.read_or_create_note(vault_id, resolved_path);
    }
    return await this.notes_port.read_note(vault_id, resolved_path);
  }

  private apply_opened_note(doc: NoteDoc, buffer_id?: string) {
    this.notes_store.add_note(doc.meta);
    if (!is_draft_note_path(doc.meta.path)) {
      this.notes_store.add_recent_note(doc.meta);
    }

    if (this.editor_store.open_note?.meta.id !== doc.meta.id) {
      this.keep_unsaved_open_note();
    }

    this.editor_store.set_open_note(
      to_open_note_state(doc, buffer_id ? { buffer_id } : undefined),
    );
  }

  private open_note_result(resolved_path: NotePath): NoteOpenResult {
    return {
      status: "opened",
      selected_folder_path: parent_folder_path(resolved_path),
    };
  }

  private async cleanup_missing_open_note(
    vault_id: VaultId,
    note_path: NotePath,
  ) {
    await this.run_index_update(() =>
      this.index_port
        .remove_note(vault_id, note_path)
        .catch((error: unknown) => {
          log.error("Stale index cleanup failed", {
            path: String(note_path),
            error,
          });
        }),
    );
    this.notes_store.remove_note(note_path);
    this.notes_store.remove_recent_note(note_path);
  }

  private resolve_save_context(target: SaveTarget): {
    vault_id: VaultId;
    open_note: OpenEditorNote;
    session: SaveSession;
  } | null {
    const vault_id = this.get_active_vault_id();
    const session = this.resolve_save_session(target);
    if (!vault_id || !session) {
      return null;
    }

    const open_note = session.editor_store.open_note;
    if (!vault_id || !open_note) {
      return null;
    }

    const flushed = session.editor_service.flush();
    const pane_note =
      flushed && flushed.note_id !== open_note.meta.id
        ? flushed.note_id
        : this.find_other_tab_note(session, open_note);
    if (pane_note) {
      const message = `Save refused: the pane shows ${pane_note}, but the save would write ${open_note.meta.path}`;
      log.error(message);
      this.op_store.fail("note.save", message);
      return null;
    }

    if (flushed) {
      session.editor_store.set_markdown(flushed.note_id, flushed.markdown);
    }
    const latest_open_note = session.editor_store.open_note;
    if (!latest_open_note) {
      return null;
    }
    return {
      vault_id,
      open_note: latest_open_note,
      session,
    };
  }

  // During a rename or the open of a note, the open note has no tab yet. Only a
  // note that has its own, inactive tab is in the wrong pane.
  private find_other_tab_note(
    session: SaveSession,
    open_note: OpenEditorNote,
  ): NotePath | null {
    const tabs = this.tab_store;
    const shown =
      session.target === "primary" ? tabs?.active_tab : tabs?.secondary_tab;
    if (shown?.kind !== "note") return null;
    const own = tabs?.find_tab_in_pane(session.target, open_note.meta.path);
    return own && own.id !== shown.id ? shown.note_path : null;
  }

  private sync_flushed_markdown(session: SaveSession, note_id: NotePath) {
    const flushed = session.editor_service.flush();
    if (!flushed || flushed.note_id !== note_id) {
      return;
    }
    session.editor_store.set_markdown(flushed.note_id, flushed.markdown);
  }

  private name_untitled_note(
    { editor_store, editor_service }: SaveSession,
    plan: SavePlan,
  ) {
    if (plan.kind !== "save_untitled") return;
    const { meta, markdown } = plan.open_note;
    const name = note_name_from_path(plan.target_path);
    const refused_name = this.names_of_drafts.get(meta.path);
    const named = replace_untitled_title(markdown, name, refused_name);
    if (named === markdown) return;
    this.names_of_drafts.set(meta.path, name);
    const named_markdown = as_markdown_text(named);
    editor_store.set_markdown(meta.id, named_markdown);
    editor_service.sync_visual_from_markdown_undoable(named_markdown);
    plan.open_note = { ...plan.open_note, markdown: named_markdown };
  }

  // Runs the formatter on the snapshot about to be written and pushes the
  // result into the editor, so the save writes formatted bytes in one pass
  // (replacing the old dirty→clean reactor that re-saved after formatting).
  private async apply_format_on_save(session: SaveSession, plan: SavePlan) {
    if (!this.format_on_save) {
      return;
    }
    const open_note = plan.open_note;
    const path = as_note_path(
      plan.kind === "save_untitled" ? plan.target_path : open_note.meta.path,
    );
    const snapshot = open_note.markdown;

    let formatted: MarkdownText | null;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      formatted = await Promise.race([
        this.format_on_save.format(path, snapshot),
        new Promise<null>((resolve) => {
          timeout = setTimeout(() => {
            resolve(null);
          }, FORMAT_ON_SAVE_TIMEOUT_MS);
        }),
      ]);
    } catch (error) {
      log.warn("Format-on-save failed; saving unformatted", {
        path: String(path),
        error: error_message(error),
      });
      return;
    } finally {
      clearTimeout(timeout);
    }
    if (formatted === null || formatted === snapshot) {
      return;
    }

    // Keystrokes typed during the async format must never be lost: re-read
    // through a forced serialize flush (the store value can lag the live
    // document) and keep the user's newer content unformatted if the
    // snapshot went stale. No await between this check and set_markdown.
    this.sync_flushed_markdown(session, open_note.meta.id);
    const current = session.editor_store.open_note;
    if (!current || current.meta.id !== open_note.meta.id) {
      return;
    }
    if (current.markdown !== snapshot) {
      return;
    }

    session.editor_store.set_markdown(open_note.meta.id, formatted);
    session.editor_service.sync_visual_from_markdown_undoable(formatted);
    this.format_on_save.on_applied?.(path, formatted);
  }

  // A clean buffer has nothing to write, and rewriting it only bumps the mtime
  // and fans out watcher events. The zeroed guard mtime is the one exception:
  // "keep my changes" must overwrite the disk even when the buffer is clean.
  private is_already_on_disk(plan: SavePlan): boolean {
    return (
      plan.kind === "save_existing" &&
      !plan.open_note.is_dirty &&
      this.resolve_expected_mtime(plan.open_note) !== undefined
    );
  }

  private resolve_save_plan(
    open_note: OpenEditorNote,
    target_path: NotePath | null,
    overwrite: boolean,
  ): SavePlanDecision {
    if (!is_draft_note_path(open_note.meta.path)) {
      return {
        status: "ready",
        plan: {
          kind: "save_existing",
          open_note,
        },
      };
    }

    if (!target_path) {
      return { status: "skipped" };
    }

    const target_exists = note_path_exists(this.notes_store.notes, target_path);
    if (target_exists && !overwrite) {
      return { status: "conflict" };
    }

    return {
      status: "ready",
      plan: {
        kind: "save_untitled",
        open_note,
        target_path,
        overwrite,
      },
    };
  }

  // Returns the bytes the write actually put on disk, which the caller uses as
  // the clean baseline: the store can move past them while the write is in
  // flight, and baselining that newer value marks the buffer clean over
  // content no writer ever saw.
  private async run_save_plan(
    vault_id: VaultId,
    session: SaveSession,
    plan: SavePlan,
    options: SaveNoteOptions,
  ): Promise<MarkdownText | null> {
    const written: { markdown: MarkdownText | null } = { markdown: null };
    await this.enqueue_write(
      `note.save:${plan.open_note.meta.id}`,
      async () => {
        if (this.moves.size > 0) await this.wait_for_move(session.target);
        const refreshed_plan = this.refresh_save_plan(session, plan);
        written.markdown = refreshed_plan.open_note.markdown;
        if (refreshed_plan.kind === "save_untitled") {
          await this.save_untitled_note(
            vault_id,
            session,
            refreshed_plan.open_note,
            refreshed_plan.target_path,
            refreshed_plan.overwrite,
          );
          return;
        }
        await this.track(
          this.writes,
          [refreshed_plan.open_note.meta.path],
          this.write_existing_note(
            vault_id,
            session,
            refreshed_plan.open_note,
            options,
          ),
        );
      },
    );
    return written.markdown;
  }

  private refresh_save_plan(session: SaveSession, plan: SavePlan): SavePlan {
    const current_open_note = session.editor_store.open_note;
    if (!current_open_note) {
      return plan;
    }

    const is_same_note =
      current_open_note.meta.id === plan.open_note.meta.id ||
      current_open_note.buffer_id === plan.open_note.buffer_id;
    if (plan.kind === "save_existing" && is_same_note) {
      return {
        ...plan,
        open_note: current_open_note,
      };
    }

    if (
      plan.kind === "save_untitled" &&
      current_open_note.buffer_id === plan.open_note.buffer_id
    ) {
      if (is_draft_note_path(current_open_note.meta.path)) {
        return {
          ...plan,
          open_note: current_open_note,
        };
      }

      if (current_open_note.meta.path === plan.target_path) {
        return {
          kind: "save_existing",
          open_note: current_open_note,
        };
      }
    }

    return plan;
  }

  private async write_existing_note(
    vault_id: VaultId,
    session: SaveSession,
    open_note: OpenEditorNote,
    options: SaveNoteOptions,
  ) {
    this.on_file_written?.(open_note.meta.path);
    let new_mtime: number;
    if (this.vault_store.is_vault_mode && !options.raw) {
      const result = await this.notes_port.write_and_index_note(
        vault_id,
        open_note.meta.id,
        open_note.markdown,
        this.resolve_expected_mtime(open_note),
      );
      new_mtime = result.new_mtime;
      this.notes_store.update_note_after_save(
        open_note.meta.id,
        result.blurb,
        result.color ?? undefined,
        result.icon ?? undefined,
      );
    } else {
      new_mtime = await this.notes_port.write_note(
        vault_id,
        open_note.meta.id,
        open_note.markdown,
        this.resolve_expected_mtime(open_note),
      );
    }
    // Second arm, now that the mtime exists: the pre-write arm above covers the
    // events that land while the write is in flight, this one covers every
    // later echo of the same bytes by identity rather than by count.
    this.on_file_written?.(open_note.meta.path, { mtime_ms: new_mtime });
    session.editor_store.mark_clean(open_note.meta.id, new_mtime);
    this.propagate_mtime_to_other_pane(session, open_note.meta.id, new_mtime);
  }

  private propagate_mtime_to_other_pane(
    writing_session: SaveSession,
    note_id: NoteId,
    new_mtime: number,
  ): void {
    if (writing_session.target === "primary") {
      this.secondary_editor_manager?.propagate_mtime(note_id, new_mtime);
    } else {
      if (this.editor_store.open_note?.meta.id === note_id) {
        this.editor_store.update_mtime(note_id, new_mtime);
      }
    }
  }

  private resolve_expected_mtime(
    open_note: OpenEditorNote,
  ): number | undefined {
    return open_note.meta.mtime_ms > 0 ? open_note.meta.mtime_ms : undefined;
  }

  private resolve_saved_path(
    fallback_note: OpenEditorNote,
    session: SaveSession,
  ): NotePath {
    return as_note_path(
      session.editor_store.open_note?.meta.path ?? fallback_note.meta.path,
    );
  }

  reset_save_operation() {
    this.active_save_count = 0;
    this.pending_save_error = null;
    this.op_store.reset("note.save");
  }

  reset_asset_write_operation() {
    this.op_store.reset("asset.write");
  }

  reset_rename_operation() {
    this.op_store.reset("note.rename");
  }

  private begin_save_operation() {
    if (this.active_save_count === 0) {
      this.pending_save_error = null;
      this.start_operation("note.save");
    }
    this.active_save_count += 1;
  }

  private finish_save_operation(error: string | null) {
    if (error) {
      this.pending_save_error = error;
    }

    this.active_save_count = Math.max(0, this.active_save_count - 1);
    if (this.active_save_count > 0) {
      return;
    }

    const final_error = this.pending_save_error;
    this.pending_save_error = null;
    if (final_error) {
      this.op_store.fail("note.save", final_error);
      return;
    }
    this.succeed_operation("note.save");
  }

  private async save_untitled_note(
    vault_id: VaultId,
    session: SaveSession,
    open_note: NonNullable<EditorStore["open_note"]>,
    target_path: NotePath,
    overwrite: boolean,
  ) {
    const old_path = open_note.meta.path;

    try {
      this.on_file_written?.(target_path);
      const created_meta = await this.notes_port.create_note(
        vault_id,
        target_path,
        open_note.markdown,
      );
      this.on_file_written?.(target_path, {
        mtime_ms: created_meta.mtime_ms,
      });
      this.index_note_in_background(vault_id, created_meta.id);
      this.notes_store.add_note(created_meta);
      session.editor_service.rename_buffer(old_path, target_path);
      session.editor_store.update_open_note_path(target_path);
      session.editor_store.mark_clean(target_path, created_meta.mtime_ms);
      this.notes_store.add_recent_note(created_meta);
      return;
    } catch (error) {
      if (!this.is_note_exists_error(error)) {
        throw error;
      }
      if (!overwrite) {
        throw error;
      }
    }

    this.on_file_written?.(target_path);
    const new_mtime = await this.notes_port.write_note(
      vault_id,
      target_path,
      open_note.markdown,
    );
    this.on_file_written?.(target_path, { mtime_ms: new_mtime });
    this.index_note_in_background(vault_id, target_path);
    const written = await this.notes_port.read_note(vault_id, target_path);
    this.notes_store.add_note(written.meta);
    session.editor_service.rename_buffer(old_path, target_path);
    session.editor_store.update_open_note_path(target_path);
    session.editor_store.mark_clean(target_path, new_mtime);
    this.notes_store.add_recent_note(written.meta);
  }

  // Background-tab saves bypass the editor buffer, so they carry their own
  // guard: without expected_mtime a stale cached buffer silently overwrites
  // whatever an agent wrote to the same note on disk.
  async write_note_content(
    note_path: NotePath,
    markdown: MarkdownText,
    expected_mtime?: number,
  ): Promise<number | null> {
    const vault = this.vault_store.vault;
    if (!vault) return null;
    this.on_file_written?.(note_path);
    const new_mtime = await this.notes_port.write_note(
      vault.id,
      note_path,
      markdown,
      expected_mtime && expected_mtime > 0 ? expected_mtime : undefined,
    );
    this.on_file_written?.(note_path, { mtime_ms: new_mtime });
    return new_mtime;
  }

  private async rename_note_with_overwrite_if_needed(
    vault_id: VaultId,
    from_path: NotePath,
    to_path: NotePath,
    overwrite: boolean,
    on_target_deleted: () => void,
  ) {
    // A rename is a removal at one path and a creation at the other, and both
    // sides reach the watcher as self-writes that nothing armed before now.
    this.on_file_written?.(from_path, { kind: "removal" });
    this.on_file_written?.(to_path);

    try {
      await this.notes_port.rename_note(vault_id, from_path, to_path);
      return;
    } catch (error) {
      if (!overwrite || !this.is_note_exists_error(error)) {
        throw error;
      }
    }

    if (
      this.editor_store.open_note?.meta.id === to_path &&
      this.editor_store.open_note.meta.id !== from_path
    ) {
      throw new Error("cannot overwrite note that is currently open");
    }

    this.on_file_written?.(to_path, { kind: "removal" });
    await this.notes_port.delete_note(vault_id, to_path);
    on_target_deleted();
    this.notes_store.remove_note(to_path);
    this.notes_store.remove_recent_note(to_path);
    await this.notes_port.rename_note(vault_id, from_path, to_path);
  }

  private is_not_found_error(error: unknown): boolean {
    if (error instanceof Error && error.name === "NotFoundError") return true;
    const message = error_message(error).toLowerCase();
    return (
      message.includes("not found") ||
      message.includes("no such file") ||
      message.includes("could not be found")
    );
  }

  private is_disk_conflict_error(error: unknown): boolean {
    return error_message(error).startsWith("conflict:");
  }

  private is_note_exists_error(error: unknown): boolean {
    const message = error_message(error).toLowerCase();
    return (
      message.includes("note already exists") ||
      message.includes("already exists") ||
      message.includes("destination already exists")
    );
  }

  private resolve_save_session(target: SaveTarget): SaveSession | null {
    if (target === "primary") {
      return {
        target: "primary",
        editor_store: this.editor_store,
        editor_service: this.editor_service,
      };
    }

    if (target === "secondary") {
      const editor_store = this.secondary_editor_manager?.get_editor_store();
      const editor_service = this.secondary_editor_manager?.get_editor();
      if (!editor_store || !editor_service) {
        return null;
      }
      return {
        target: "secondary",
        editor_store,
        editor_service,
      };
    }

    if (
      this.secondary_editor_manager?.is_active() &&
      this.secondary_editor_manager.get_open_note() &&
      this.secondary_editor_manager.get_active_pane() === "secondary"
    ) {
      return this.resolve_save_session("secondary");
    }

    return this.resolve_save_session("primary");
  }

  async invalidate_asset_cache(vault_id: VaultId, asset_path: string) {
    await this.assets_port.invalidate_asset_cache(vault_id, asset_path);
  }
}
