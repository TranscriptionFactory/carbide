import type { NotesPort } from "$lib/features/note";
import type { SearchPort, WorkspaceIndexPort } from "$lib/features/search";
import type { EditorService, EditorStore } from "$lib/features/editor";
import type { TabStore } from "$lib/features/tab";
import {
  as_markdown_text,
  as_note_path,
  as_vault_id,
  type MarkdownText,
  type NotePath,
  type VaultId,
} from "$lib/shared/types/ids";
import { error_message } from "$lib/shared/utils/error_message";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("link_repair_service");

export type LinkRepairResult = {
  scanned: number;
  rewritten: number;
  failed: string[];
};

export type LinkRepairProgress = {
  processed: number;
  total: number;
};

type RepairEditor = Pick<
  EditorService,
  "flush" | "sync_visual_from_markdown_undoable"
>;

type RepairEditors = {
  primary: RepairEditor | null;
  secondary: RepairEditor | null;
  secondary_store: EditorStore | null;
};

type RewriteTarget = {
  vault_id: VaultId;
  note_path: NotePath;
  old_source_path: string;
  new_source_path: string;
  target_map: Record<string, string>;
};

type RewriteStatus = "unchanged" | "rewritten" | "failed";

type UnsavedText = {
  read: () => MarkdownText | null;
  replace: (markdown: MarkdownText) => void;
};

const MAX_REWRITES_WHILE_TYPING = 5;

export class LinkRepairService {
  constructor(
    private readonly notes_port: NotesPort,
    private readonly search_port: SearchPort,
    private readonly index_port: WorkspaceIndexPort,
    private readonly editor_store: EditorStore,
    private readonly tab_store: TabStore,
    private readonly now_ms: () => number,
    private readonly close_editor_buffer: (path: NotePath) => void = () => {},
    private readonly on_file_written: (
      path: string,
      mtime_ms?: number,
    ) => void = () => {},
    private readonly get_editors: () => RepairEditors = () => ({
      primary: null,
      secondary: null,
      secondary_store: null,
    }),
  ) {}

  private find_matching_open_note(
    note_path: NotePath,
    old_source_path: string,
    new_source_path: string,
  ) {
    const open_note = this.editor_store.open_note;
    if (!open_note) return null;
    if (open_note.meta.id === note_path) return open_note;
    if (
      old_source_path !== new_source_path &&
      String(open_note.meta.id) === old_source_path
    ) {
      return open_note;
    }
    return null;
  }

  private show_in_primary_editor(markdown: MarkdownText): void {
    const open_note = this.editor_store.open_note;
    if (!open_note) return;
    this.editor_store.set_open_note({
      ...open_note,
      markdown,
      buffer_id: `${open_note.buffer_id}:repair-links:${String(this.now_ms())}`,
    });
  }

  // Text that is only in an editor or in a tab gets its links there: a write
  // to disk below it makes the next save a conflict or drops the text.
  private find_unsaved_text(target: RewriteTarget): UnsavedText | null {
    const is_target = (path: string) =>
      path === String(target.note_path) || path === target.old_source_path;
    const editors = this.get_editors();

    const primary_note = this.editor_store.open_note;
    if (primary_note && is_target(primary_note.meta.id)) {
      if (!primary_note.is_dirty) return null;
      return {
        read: () => {
          editors.primary?.flush();
          return this.editor_store.open_note?.markdown ?? null;
        },
        replace: (markdown) => {
          this.show_in_primary_editor(markdown);
        },
      };
    }

    const { secondary, secondary_store } = editors;
    const secondary_note = secondary_store?.open_note;
    if (
      secondary &&
      secondary_note?.is_dirty &&
      is_target(secondary_note.meta.id)
    ) {
      return {
        read: () => {
          secondary.flush();
          return secondary_store?.open_note?.markdown ?? null;
        },
        replace: (markdown) => {
          secondary.sync_visual_from_markdown_undoable(markdown);
          secondary_store?.set_markdown(secondary_note.meta.id, markdown);
        },
      };
    }

    return this.find_unsaved_cached_text(is_target);
  }

  private find_unsaved_cached_text(
    is_target: (path: string) => boolean,
  ): UnsavedText | null {
    const tab = this.tab_store.tabs.find(
      (entry) =>
        entry.kind === "note" &&
        is_target(entry.note_path) &&
        this.tab_store.get_cached_note(entry.id)?.is_dirty,
    );
    if (!tab) return null;
    return {
      read: () => this.tab_store.get_cached_note(tab.id)?.markdown ?? null,
      replace: (markdown) => {
        const cached = this.tab_store.get_cached_note(tab.id);
        if (cached) {
          this.tab_store.set_cached_note(tab.id, { ...cached, markdown });
        }
      },
    };
  }

  // The user can type while the rewrite runs, so a rewrite counts only when
  // the text it started from is still the current text.
  private async rewrite_unsaved_text(
    target: RewriteTarget,
    unsaved: UnsavedText,
  ): Promise<RewriteStatus> {
    for (let count = 0; count < MAX_REWRITES_WHILE_TYPING; count += 1) {
      const markdown = unsaved.read();
      if (markdown === null) return "failed";
      const result = await this.rewrite(target, markdown);
      if (unsaved.read() !== markdown) continue;
      if (!result.changed) return "unchanged";
      unsaved.replace(as_markdown_text(result.markdown));
      return "rewritten";
    }
    return "failed";
  }

  private rewrite(target: RewriteTarget, markdown: MarkdownText) {
    return this.search_port.rewrite_note_links(
      target.vault_id,
      markdown,
      target.old_source_path,
      target.new_source_path,
      target.target_map,
    );
  }

  private async rewrite_open_note(
    target: RewriteTarget,
    open_note: NonNullable<EditorStore["open_note"]>,
  ): Promise<RewriteStatus> {
    const result = await this.rewrite(target, open_note.markdown);
    if (!result.changed) return "unchanged";
    if (this.editor_store.open_note?.markdown !== open_note.markdown) {
      return this.rewrite_note_text(target);
    }
    if (this.editor_store.open_note.is_dirty) {
      return this.rewrite_note_text(target);
    }

    const rewritten = as_markdown_text(result.markdown);
    this.show_in_primary_editor(rewritten);
    const new_mtime = await this.write_guarded(
      target.vault_id,
      target.note_path,
      rewritten,
      open_note.meta.mtime_ms,
    );
    if (new_mtime === null) return "failed";
    this.editor_store.update_mtime(open_note.meta.id, new_mtime);
    await this.index_port.upsert_note(target.vault_id, target.note_path);
    return "rewritten";
  }

  private async rewrite_closed_note(
    target: RewriteTarget,
  ): Promise<RewriteStatus> {
    const { vault_id, note_path, old_source_path, new_source_path } = target;
    const doc = await this.notes_port.read_note(vault_id, note_path);
    const result = await this.rewrite(target, doc.markdown);
    if (!result.changed) return "unchanged";

    const new_mtime = await this.write_guarded(
      vault_id,
      note_path,
      as_markdown_text(result.markdown),
      doc.meta.mtime_ms,
    );
    if (new_mtime === null) return "failed";

    await this.index_port.upsert_note(vault_id, note_path);
    this.tab_store.invalidate_cache_by_path(note_path);

    if (old_source_path !== new_source_path) {
      const old_note_path = as_note_path(old_source_path);
      this.tab_store.invalidate_cache_by_path(old_note_path);
      this.close_editor_buffer(old_note_path);
    }

    this.close_editor_buffer(note_path);
    return "rewritten";
  }

  private async rewrite_note_text(
    target: RewriteTarget,
  ): Promise<RewriteStatus> {
    const unsaved = this.find_unsaved_text(target);
    if (unsaved) return this.rewrite_unsaved_text(target, unsaved);

    const open_note = this.find_matching_open_note(
      target.note_path,
      target.old_source_path,
      target.new_source_path,
    );
    if (open_note) return this.rewrite_open_note(target, open_note);
    return this.rewrite_closed_note(target);
  }

  // Link repair has no user to prompt, so a note that moved under the rewrite
  // is skipped rather than clobbered: the rewrite was computed from bytes that
  // are no longer on disk.
  private async write_guarded(
    vault_id: VaultId,
    note_path: NotePath,
    markdown: MarkdownText,
    expected_mtime: number,
  ): Promise<number | null> {
    this.on_file_written(note_path);
    try {
      const new_mtime = await this.notes_port.write_note(
        vault_id,
        note_path,
        markdown,
        expected_mtime > 0 ? expected_mtime : undefined,
      );
      this.on_file_written(note_path, new_mtime);
      return new_mtime;
    } catch (error) {
      this.tab_store.mark_conflict(note_path);
      log.warn("Link rewrite skipped: the note was not written", {
        note_path,
        error: error_message(error),
      });
      return null;
    }
  }

  // For text that is not in a note, such as the text of a checkpoint.
  async rewrite_links_in_text(
    vault_id: string,
    markdown: string,
    old_source_path: string,
    new_source_path: string,
    target_map: Readonly<Record<string, string>>,
  ): Promise<string> {
    const result = await this.search_port.rewrite_note_links(
      as_vault_id(vault_id),
      markdown,
      old_source_path,
      new_source_path,
      target_map,
    );
    return result.markdown;
  }

  async repair_links(
    vault_id: VaultId,
    path_map: Map<string, string>,
    on_progress?: (progress: LinkRepairProgress) => void,
  ): Promise<LinkRepairResult> {
    if (path_map.size === 0) {
      return { scanned: 0, rewritten: 0, failed: [] };
    }

    const result: LinkRepairResult = {
      scanned: 0,
      rewritten: 0,
      failed: [],
    };

    const target_map = Object.fromEntries(path_map);
    on_progress?.({ processed: 0, total: path_map.size });
    const sources = await this.search_port.find_link_sources(
      vault_id,
      target_map,
    );
    const rewrites = [
      ...sources.map((path) => [path, path] as const),
      ...[...path_map].filter(([, new_path]) => new_path.endsWith(".md")),
    ];
    const total = rewrites.length;
    on_progress?.({ processed: 0, total });

    for (const [old_path, new_path] of rewrites) {
      result.scanned += 1;
      const status = await this.rewrite_note_file({
        vault_id,
        note_path: as_note_path(new_path),
        old_source_path: old_path,
        new_source_path: new_path,
        target_map,
      });
      if (status === "rewritten") result.rewritten += 1;
      if (status === "failed") result.failed.push(new_path);
      on_progress?.({ processed: result.scanned, total });
    }

    return result;
  }

  private async rewrite_note_file(
    target: RewriteTarget,
  ): Promise<RewriteStatus> {
    try {
      return await this.rewrite_note_text(target);
    } catch (error) {
      log.warn("Rewrite links failed", {
        note_path: target.note_path,
        old_source_path: target.old_source_path,
        new_source_path: target.new_source_path,
        error: error_message(error),
      });
      return "failed";
    }
  }
}
