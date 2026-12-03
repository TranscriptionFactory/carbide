import type {
  OpenNoteState,
  CursorInfo,
  EditorSelectionSnapshot,
} from "$lib/shared/types/editor";
import type { NoteId, NotePath } from "$lib/shared/types/ids";
import { note_name_from_path } from "$lib/shared/utils/path";
import type { EditorMode } from "$lib/shared/types/editor";
import type { EditorWidthMode } from "$lib/shared/types/editor_settings";
import type { BlockAnchor } from "$lib/features/editor/adapters/cursor_offset_mapper";
import type { EditorView as SourceEditorView } from "@codemirror/view";

export type PendingCursorRestore = {
  markdown_cursor_offset: number;
  source_cursor_offset: number;
  scroll_fraction: number;
};

const ZOOM_MIN = 0.5;
const ZOOM_MAX = 2.0;
const ZOOM_STEP = 0.1;

export class EditorStore {
  open_note = $state<OpenNoteState | null>(null);
  cursor = $state<CursorInfo | null>(null);
  last_saved_at = $state<number | null>(null);
  session_revision = $state(0);
  editor_mode = $state<EditorMode>("visual");
  split_view = $state(false);
  cursor_offset = $state(0);
  cursor_block_anchor = $state<BlockAnchor | null>(null);
  scroll_fraction = $state(0);
  selection = $state<EditorSelectionSnapshot | null>(null);
  source_content_getter: (() => string) | null = null;
  source_view_getter: (() => SourceEditorView | null) | null = null;
  // Publishes the source editor's debounced edit now; false if none waited.
  source_pending_flush: (() => boolean) | null = null;
  zoom = $state(1.0);
  pending_heading_fragment = $state<string | null>(null);
  // 0-based markdown line to scroll to once the target note is in the session,
  // the line counterpart of pending_heading_fragment. Sections open this way.
  pending_line_scroll = $state<number | null>(null);
  pending_cursor_restore = $state<PendingCursorRestore | null>(null);
  width_mode_overrides = $state<Record<string, EditorWidthMode>>({});
  // The buffer is showing streamed AI text the user has not accepted yet.
  // Persisting that is wrong twice over: rejecting would leave it on disk, and
  // saving moves disk out from under the proposal accept diffs against.
  ai_preview_active = $state(false);
  // The live document is ahead of the serialized markdown snapshot: LSP
  // diagnostics and other snapshot consumers have to wait for serialization.
  doc_ahead_of_snapshot = $state(false);

  set_doc_ahead_of_snapshot(ahead: boolean) {
    this.doc_ahead_of_snapshot = ahead;
  }

  set_width_mode_override(note_path: string, mode: EditorWidthMode) {
    this.width_mode_overrides = {
      ...this.width_mode_overrides,
      [note_path]: mode,
    };
  }

  clear_width_mode_override(note_path: string) {
    if (!(note_path in this.width_mode_overrides)) return;
    const { [note_path]: _removed, ...rest } = this.width_mode_overrides;
    this.width_mode_overrides = rest;
  }

  set_ai_preview_active(active: boolean) {
    this.ai_preview_active = active;
  }

  set_pending_heading_fragment(fragment: string | null) {
    this.pending_heading_fragment = fragment;
  }

  set_pending_line_scroll(line: number | null) {
    this.pending_line_scroll = line;
  }

  set_pending_cursor_restore(restore: PendingCursorRestore) {
    this.pending_cursor_restore = restore;
  }

  consume_pending_cursor_restore(): PendingCursorRestore | null {
    const r = this.pending_cursor_restore;
    this.pending_cursor_restore = null;
    return r;
  }

  set_source_content_getter(fn: () => string) {
    this.source_content_getter = fn;
  }

  clear_source_content_getter() {
    this.source_content_getter = null;
  }

  set_source_view_getter(fn: () => SourceEditorView | null) {
    this.source_view_getter = fn;
  }

  clear_source_view_getter() {
    this.source_view_getter = null;
  }

  set_source_pending_flush(fn: () => boolean) {
    this.source_pending_flush = fn;
  }

  clear_source_pending_flush() {
    this.source_pending_flush = null;
  }

  set_open_note(open_note: OpenNoteState) {
    this.open_note = open_note;
    this.cursor = null;
    this.last_saved_at = open_note.meta.mtime_ms || null;
    this.selection = null;
    this.cursor_offset = 0;
    this.scroll_fraction = 0;
    this.doc_ahead_of_snapshot = false;
  }

  clear_open_note() {
    this.open_note = null;
    this.editor_mode = "visual";
    this.split_view = false;
    this.cursor = null;
    this.last_saved_at = null;
    this.selection = null;
    this.pending_cursor_restore = null;
    this.ai_preview_active = false;
    this.doc_ahead_of_snapshot = false;
  }

  set_markdown(note_id: NoteId, markdown: OpenNoteState["markdown"]) {
    if (!this.open_note) return;
    if (this.open_note.meta.id !== note_id) return;
    this.open_note = {
      ...this.open_note,
      markdown,
    };
  }

  set_dirty(note_id: NoteId, is_dirty: boolean) {
    if (!this.open_note) return;
    if (this.open_note.meta.id !== note_id) return;
    this.open_note = {
      ...this.open_note,
      is_dirty,
    };
  }

  mark_clean(note_id: NoteId, saved_at_ms?: number) {
    if (!this.open_note) return;
    if (this.open_note.meta.id !== note_id) return;
    this.open_note = {
      ...this.open_note,
      is_dirty: false,
      ...(saved_at_ms !== undefined && {
        meta: { ...this.open_note.meta, mtime_ms: saved_at_ms },
      }),
    };
    if (saved_at_ms !== undefined) {
      this.last_saved_at = saved_at_ms;
    }
  }

  update_mtime(note_id: NoteId, mtime_ms: number) {
    if (!this.open_note) return;
    if (this.open_note.meta.id !== note_id) return;
    this.open_note = {
      ...this.open_note,
      meta: { ...this.open_note.meta, mtime_ms },
    };
  }

  update_open_note_path(new_path: NotePath) {
    if (!this.open_note) return;
    const name = note_name_from_path(new_path);
    this.open_note = {
      ...this.open_note,
      meta: {
        ...this.open_note.meta,
        id: new_path,
        path: new_path,
        name,
        title: name,
      },
    };
  }

  update_open_note_path_prefix(old_prefix: string, new_prefix: string) {
    if (!this.open_note) return;
    const current_path = this.open_note.meta.path;
    if (!current_path.startsWith(old_prefix)) return;

    const new_path =
      `${new_prefix}${current_path.slice(old_prefix.length)}` as NotePath;
    const name = note_name_from_path(new_path);
    this.open_note = {
      ...this.open_note,
      meta: {
        ...this.open_note.meta,
        id: new_path,
        path: new_path,
        name,
        title: name,
      },
    };
  }

  set_cursor(note_id: NoteId, cursor: CursorInfo | null) {
    if (!this.open_note) return;
    if (this.open_note.meta.id !== note_id) return;
    this.cursor = cursor;
  }

  set_selection(note_id: NoteId, selection: EditorSelectionSnapshot | null) {
    if (!this.open_note) return;
    if (this.open_note.meta.id !== note_id) return;
    this.selection = selection;
  }

  set_editor_mode(mode: EditorMode) {
    if (this.editor_mode === mode) return;
    this.editor_mode = mode;
  }

  toggle_editor_mode() {
    const cycle: Record<EditorMode, EditorMode> = {
      visual: "source",
      source: "visual",
      read_only: "visual",
    };
    this.editor_mode = cycle[this.editor_mode];
  }

  toggle_split_view() {
    this.split_view = !this.split_view;
  }

  set_split_view(enabled: boolean) {
    this.split_view = enabled;
  }

  set_cursor_offset(offset: number) {
    this.cursor_offset = offset;
  }

  set_cursor_block_anchor(anchor: BlockAnchor | null) {
    this.cursor_block_anchor = anchor;
  }

  set_scroll_fraction(fraction: number) {
    this.scroll_fraction = fraction;
  }

  zoom_in() {
    this.zoom = Math.min(
      ZOOM_MAX,
      Math.round((this.zoom + ZOOM_STEP) * 10) / 10,
    );
  }

  zoom_out() {
    this.zoom = Math.max(
      ZOOM_MIN,
      Math.round((this.zoom - ZOOM_STEP) * 10) / 10,
    );
  }

  zoom_reset() {
    this.zoom = 1.0;
  }

  get zoom_percent(): number {
    return Math.round(this.zoom * 100);
  }

  reset() {
    this.open_note = null;
    this.cursor = null;
    this.last_saved_at = null;
    this.editor_mode = "visual";
    this.split_view = false;
    this.cursor_offset = 0;
    this.cursor_block_anchor = null;
    this.scroll_fraction = 0;
    this.selection = null;
    this.source_content_getter = null;
    this.source_view_getter = null;
    this.pending_cursor_restore = null;
    this.ai_preview_active = false;
    this.doc_ahead_of_snapshot = false;
  }
}
