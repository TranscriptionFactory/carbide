import { tick } from "svelte";
import type { NotesPort } from "$lib/features/note";
import type { SearchPort, WorkspaceIndexPort } from "$lib/features/search";
import type { EditorService, EditorStore } from "$lib/features/editor";
import type { Pane, TabStore } from "$lib/features/tab";
import type { OpenNoteState } from "$lib/shared/types/editor";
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
  | "flush"
  | "flush_shared_document"
  | "mark_clean"
  | "sync_visual_from_markdown_undoable"
>;

type RepairEditors = {
  primary: RepairEditor | null;
  secondary: RepairEditor | null;
  secondary_store: EditorStore | null;
  is_vault_open: (vault_id: VaultId) => boolean;
};

type RewriteTarget = {
  vault_id: VaultId;
  note_path: NotePath;
  old_source_path: string;
  new_source_path: string;
  target_map: Record<string, string>;
};

type RewriteStatus = "unchanged" | "rewritten" | "failed";

type RewriteAttempt = RewriteStatus | "text_changed";

type OpenPane = {
  pane: Pane;
  note: OpenNoteState;
  store: EditorStore;
  editor: RepairEditor | null;
};

type OpenCopy = {
  place: string;
  note: OpenNoteState;
  show_unsaved: (markdown: MarkdownText) => void;
};

const MAX_ATTEMPTS = 3;

function same_copies(before: OpenCopy[], after: OpenCopy[]): boolean {
  return (
    before.length === after.length &&
    before.every(({ place, note }, index) => {
      const other = after[index];
      return (
        other?.place === place &&
        other.note.markdown === note.markdown &&
        other.note.is_dirty === note.is_dirty &&
        other.note.meta.mtime_ms === note.meta.mtime_ms
      );
    })
  );
}

export class LinkRepairService {
  constructor(
    private readonly notes_port: NotesPort,
    private readonly search_port: SearchPort,
    private readonly index_port: WorkspaceIndexPort,
    private readonly editor_store: EditorStore,
    private readonly tab_store: TabStore,
    private readonly close_editor_buffer: (path: NotePath) => void = () => {},
    private readonly on_file_written: (
      path: string,
      mtime_ms?: number,
    ) => void = () => {},
    private readonly get_editors: () => RepairEditors = () => ({
      primary: null,
      secondary: null,
      secondary_store: null,
      is_vault_open: () => true,
    }),
  ) {}

  // Until the tabs follow a move, a note is open at its old path. A path that
  // the same move takes from a different note still shows that other note.
  private is_target(target: RewriteTarget, path: string): boolean {
    if (path === target.old_source_path) return true;
    return path === String(target.note_path) && !(path in target.target_map);
  }

  private open_panes(target: RewriteTarget): OpenPane[] {
    const { primary, secondary, secondary_store, is_vault_open } =
      this.get_editors();
    if (!is_vault_open(target.vault_id)) return [];
    const panes = [
      { pane: "primary", editor: primary, store: this.editor_store },
      { pane: "secondary", editor: secondary, store: secondary_store },
    ] as const;
    return panes.flatMap(({ pane, editor, store }) => {
      const note = store?.open_note;
      if (!store || !note || !this.is_target(target, note.meta.id)) return [];
      return [{ pane, editor, store, note }];
    });
  }

  private open_copies(target: RewriteTarget): OpenCopy[] {
    const panes = this.open_panes(target);
    if (panes.some(({ note }) => note.is_dirty)) {
      for (const { editor } of panes) editor?.flush_shared_document();
      for (const { editor } of panes) editor?.flush();
    }
    return [
      ...this.open_panes(target).map((pane) => ({
        place: pane.pane,
        note: pane.note,
        show_unsaved: (markdown: MarkdownText) => {
          this.show_unsaved(pane, markdown);
        },
      })),
      ...this.unsaved_background_tabs(target),
    ];
  }

  // The cached text of a tab that a pane shows is older than the pane.
  private unsaved_background_tabs(target: RewriteTarget): OpenCopy[] {
    if (!this.get_editors().is_vault_open(target.vault_id)) return [];
    const shown = this.open_panes(target);
    return this.tab_store.tabs.flatMap((tab) => {
      if (tab.kind !== "note" || !this.is_target(target, tab.note_path)) {
        return [];
      }
      const note = this.tab_store.get_cached_note(tab.id);
      if (!note?.is_dirty) return [];
      const is_shown = shown.some(
        (open) => open.pane === tab.pane && open.note.meta.id === tab.note_path,
      );
      if (is_shown) return [];
      return [
        {
          place: tab.id,
          note,
          show_unsaved: (markdown: MarkdownText) => {
            this.tab_store.set_cached_note(tab.id, { ...note, markdown });
          },
        },
      ];
    });
  }

  private show_unsaved(open: OpenPane, markdown: MarkdownText): void {
    const { editor, store, note } = open;
    // An editor that did not follow a switch of the note yet holds the text of
    // the note before it. The store is then the source of its next document.
    if (editor?.flush()?.note_id === note.meta.id) {
      editor.sync_visual_from_markdown_undoable(markdown);
    }
    store.set_markdown(note.meta.id, markdown);
    store.set_dirty(note.meta.id, true);
    this.refresh_tab_cache(open);
  }

  private refresh_tab_cache({ pane, store }: OpenPane): void {
    const note = store.open_note;
    if (!note) return;
    const tab = this.tab_store.find_tab_in_pane(pane, note.meta.path);
    if (tab?.kind !== "note" || tab.note_path !== note.meta.path) return;
    if (this.tab_store.get_cached_note(tab.id)) {
      this.tab_store.set_cached_note(tab.id, note);
    }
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

  // The user can type, save or change notes during each await, so a rewrite
  // counts only when the text it started from is still the current text.
  private async rewrite_note_text(
    target: RewriteTarget,
  ): Promise<RewriteStatus> {
    let is_file_rewritten = false;
    for (let count = 0; count < MAX_ATTEMPTS; count += 1) {
      const copies = this.open_copies(target);
      const has_unsaved_text = copies.some(({ note }) => note.is_dirty);
      const attempt = has_unsaved_text
        ? await this.rewrite_unsaved_text(target, copies)
        : await this.rewrite_saved_note(target, copies, () => {
            is_file_rewritten = true;
          });
      if (attempt === "text_changed") continue;
      return attempt === "unchanged" && is_file_rewritten
        ? "rewritten"
        : attempt;
    }
    return "failed";
  }

  // Text that is only in an editor or in a tab gets its links there: a write
  // to disk below it makes the next save a conflict or drops the text.
  private async rewrite_unsaved_text(
    target: RewriteTarget,
    copies: OpenCopy[],
  ): Promise<RewriteAttempt> {
    const results = await Promise.all(
      copies.map(({ note }) => this.rewrite(target, note.markdown)),
    );
    if (!same_copies(copies, this.open_copies(target))) return "text_changed";
    if (!results.some(({ changed }) => changed)) return "unchanged";
    copies.forEach((copy, index) => {
      const result = results[index];
      if (result?.changed) {
        copy.show_unsaved(as_markdown_text(result.markdown));
      }
    });
    return "rewritten";
  }

  private async rewrite_saved_note(
    target: RewriteTarget,
    copies: OpenCopy[],
    on_file_rewritten: () => void,
  ): Promise<RewriteAttempt> {
    const { vault_id, note_path } = target;
    const source =
      copies.find(({ place }) => place === "primary")?.note ??
      (await this.notes_port.read_note(vault_id, note_path));
    const result = await this.rewrite(target, source.markdown);
    if (!same_copies(copies, this.open_copies(target))) return "text_changed";
    if (!result.changed) return "unchanged";

    const markdown = as_markdown_text(result.markdown);
    const mtime_ms = await this.write_guarded(
      vault_id,
      note_path,
      markdown,
      source.meta.mtime_ms,
    );
    if (mtime_ms === null) {
      if (!same_copies(copies, this.open_copies(target))) return "text_changed";
      if (this.get_editors().is_vault_open(vault_id)) {
        this.tab_store.mark_conflict(note_path);
      }
      return "failed";
    }
    on_file_rewritten();
    this.accept_write_below_unsaved_text(
      target,
      source.meta.mtime_ms,
      mtime_ms,
    );
    await this.show_written_text(target, markdown, mtime_ms);
    await this.index_port.upsert_note(vault_id, note_path);
    const has_unsaved_text = this.open_copies(target).some(
      ({ note }) => note.is_dirty,
    );
    return has_unsaved_text ? "text_changed" : "rewritten";
  }

  // Unsaved text that started from the file before the rewrite can be saved
  // over it. Text from an older file keeps its time, so its save is a conflict.
  private accept_write_below_unsaved_text(
    target: RewriteTarget,
    previous_mtime_ms: number,
    mtime_ms: number,
  ): void {
    for (const { store, note } of this.open_panes(target)) {
      if (note.is_dirty && note.meta.mtime_ms === previous_mtime_ms) {
        store.update_mtime(note.meta.id, mtime_ms);
      }
    }
    for (const { place, note } of this.unsaved_background_tabs(target)) {
      if (note.meta.mtime_ms !== previous_mtime_ms) continue;
      this.tab_store.set_cached_note(place, {
        ...note,
        meta: { ...note.meta, mtime_ms },
      });
    }
  }

  private async show_written_text(
    target: RewriteTarget,
    markdown: MarkdownText,
    mtime_ms: number,
  ): Promise<void> {
    this.close_unused_buffers(target);
    const panes = this.open_panes(target);
    if (panes.some(({ note }) => note.is_dirty)) return;

    for (const { store, note } of panes) {
      store.update_mtime(note.meta.id, mtime_ms);
    }
    this.refresh_saved_tabs(target, markdown, mtime_ms);
    for (const pane of panes) this.show_unsaved(pane, markdown);
    // The source editor takes the text of the store in an effect, and
    // mark_clean compares with the text of that editor.
    await tick();
    for (const { place } of this.open_copies(target)) {
      const pane = this.open_panes(target).find((open) => open.pane === place);
      if (pane?.note.markdown !== markdown) continue;
      pane.store.mark_clean(pane.note.meta.id, mtime_ms);
      pane.editor?.mark_clean(markdown);
      this.refresh_tab_cache(pane);
    }
  }

  // The second pane exists only while its tab has a cached note, and a moved
  // note is not at the path of its tab yet: that cache gets the new text.
  private refresh_saved_tabs(
    target: RewriteTarget,
    markdown: MarkdownText,
    mtime_ms: number,
  ): void {
    if (!this.get_editors().is_vault_open(target.vault_id)) return;
    for (const tab of this.tab_store.tabs) {
      if (tab.kind !== "note" || !this.is_target(target, tab.note_path)) {
        continue;
      }
      const cached = this.tab_store.get_cached_note(tab.id);
      if (!cached || cached.is_dirty) continue;
      if (tab.id === this.tab_store.secondary_tab?.id) {
        this.tab_store.set_cached_note(tab.id, {
          ...cached,
          markdown,
          meta: { ...cached.meta, mtime_ms },
        });
      } else {
        this.tab_store.clear_cached_note(tab.id);
      }
    }
  }

  private close_unused_buffers(target: RewriteTarget): void {
    const open_path = this.editor_store.open_note?.meta.id;
    const paths = new Set([target.old_source_path, String(target.note_path)]);
    for (const path of paths) {
      if (path !== open_path) this.close_editor_buffer(as_note_path(path));
    }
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
