import type {
  BufferRestorePolicy,
  InternalLinkSource,
  EditorPort,
  EditorSession,
  FindReplaceResult,
  WikiQueryEvent,
  BlockSuggestion,
} from "$lib/features/editor/ports";
import type {
  FindMatchesListener,
  FindOptions,
  FindSelection,
} from "$lib/features/editor/domain/find_types";
import { find_scroll_container } from "$lib/features/editor/domain/scroll_container";
import { md_offset_from_line_character } from "$lib/features/editor/adapters/lsp_plugin_utils";
import {
  measure_rendered_heading_tops,
  measure_source_line_tops,
  scroll_source_to_line,
} from "$lib/features/editor/adapters/heading_geometry";
import {
  get_source_selection,
  SourceFind,
  type SourceFindRequest,
} from "$lib/features/editor/adapters/source_find";
import type { CiteSuggestionItem } from "$lib/features/editor/adapters/cite_suggest_plugin";
import type { AtPaletteItem } from "$lib/features/editor/adapters/at_palette_types";
import { rank_note_suggestions } from "./rank_note_suggestions";
import type { ToolbarVisibility } from "$lib/shared/types/editor_settings";
import type { Diagnostic } from "$lib/features/diagnostics";
import type { AmbientNotice } from "$lib/features/assistant";
import type { RichClipboardPayload } from "$lib/features/clipboard";
import type { BlockPlacement } from "$lib/features/editor/adapters/block_transforms";
import {
  match_query,
  format_authors,
  extract_year,
  sync_reference_to_markdown,
} from "$lib/features/reference";
import type { CslItem } from "$lib/features/reference";
import type {
  OpenNoteState,
  CursorInfo,
  EditorAiContext,
  EditorSelectionSnapshot,
  PastedImagePayload,
} from "$lib/shared/types/editor";
import type {
  MarkdownText,
  NoteId,
  NotePath,
  VaultId,
} from "$lib/shared/types/ids";
import { as_markdown_text, as_note_path } from "$lib/shared/types/ids";
import type { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import type { VaultStore } from "$lib/features/vault";
import type { OpStore } from "$lib/app";
import type { SearchService } from "$lib/features/search";
import type { OutlineHeading, OutlineStore } from "$lib/features/outline";
import type { AssetsPort, NotesPort, NotesStore } from "$lib/features/note";
import type { BasesStore } from "$lib/features/bases";
import { collect_recent_notes } from "$lib/features/editor/domain/collect_recent_notes";
import type { TagPort } from "$lib/features/tags";
import { generate_block_id } from "$lib/features/editor/domain/block_id";
import { collect_addressable_blocks as collect_blocks } from "$lib/features/editor/domain/addressable_blocks";
import { rank_tags } from "$lib/features/tags";
import { is_draft_note_path } from "$lib/features/note";
import { suggest_query } from "$lib/features/query";
import { suggest_base_spec } from "$lib/features/smart_blocks";
import { suggest_task_query } from "$lib/features/task";
import type { DslLanguage } from "$lib/features/editor/adapters/dsl_suggest_plugin";
import type {
  DslContext,
  DslSuggestProvider,
} from "$lib/shared/types/dsl_suggestion";
import { error_message } from "$lib/shared/utils/error_message";
import { compute_text_change } from "$lib/features/editor/domain/source_editor_sync";
import { create_logger } from "$lib/shared/utils/logger";

const log = create_logger("editor_service");

const AT_PALETTE_RECENTS_LIMIT = 10;

const DSL_SUGGESTERS: Record<DslLanguage, DslSuggestProvider> = {
  query: suggest_query,
  base: suggest_base_spec,
  tasks: suggest_task_query,
};

export function collect_addressable_blocks(
  markdown: string,
  note_path: string,
): BlockSuggestion[] {
  return collect_blocks(markdown).map((block) => ({ ...block, note_path }));
}

export function mint_block_in_markdown(
  markdown: string,
  suggestion: BlockSuggestion,
  block_id: string,
): string | null {
  const current = collect_addressable_blocks(
    markdown,
    suggestion.note_path,
  ).find((block) => block.end_offset === suggestion.end_offset);
  if (!current || current.text !== suggestion.text) {
    return null;
  }
  if (current.block_id) return null;
  return `${markdown.slice(0, current.end_offset)} ^${block_id}${markdown.slice(current.end_offset)}`;
}

function resolve_block_mint(
  markdown: string,
  suggestion: BlockSuggestion,
): { block_id: string; markdown: string; changed: boolean } | null {
  const current = collect_addressable_blocks(
    markdown,
    suggestion.note_path,
  ).find((block) => block.end_offset === suggestion.end_offset);
  if (!current || current.text !== suggestion.text) return null;
  if (current.block_id) {
    return { block_id: current.block_id, markdown, changed: false };
  }
  const block_id = generate_block_id();
  const updated = mint_block_in_markdown(markdown, suggestion, block_id);
  return updated ? { block_id, markdown: updated, changed: true } : null;
}

function note_name_from_path(path: string): string {
  const leaf = path.split("/").at(-1) ?? path;
  return leaf.endsWith(".md") ? leaf.slice(0, -3) : leaf;
}

export type EditorServiceCallbacks = {
  get_hotkey_label?: (action_id: string) => string | null;
  resolve_session_link?: (
    target: string,
  ) => { id: string; title: string } | null;
  read_note_markdown?: (note_path: NotePath) => Promise<MarkdownText | null>;
  commit_note_markdown?: (
    note_path: NotePath,
    expected: MarkdownText,
    updated: MarkdownText,
  ) => Promise<boolean>;
  on_command_execute?: (command_id: string) => void;
  on_internal_link_click: (
    raw_path: string,
    base_note_path: string,
    source: InternalLinkSource,
    line?: number,
  ) => void;
  on_open_document?: (file_path: string, base_note_path: string) => void;
  on_external_link_click: (url: string) => void;
  on_anchor_link_click?: (fragment: string) => void;
  on_tag_accepted?: (tag: string) => void;
  on_image_menu_action?: (action_id: string, src: string) => void;
  on_image_paste_requested: (
    note_id: NoteId,
    note_path: NotePath,
    image: PastedImagePayload,
  ) => void;
  on_file_drop_requested: (
    note_id: NoteId,
    note_path: NotePath,
    file: PastedImagePayload,
  ) => void;
  on_markdown_lsp_hover?: (
    file_path: string,
    line: number,
    character: number,
  ) => Promise<{ contents: string | null } | null>;
  on_markdown_lsp_hover_result?: (
    result: { contents: string; line: number; character: number } | null,
  ) => void;
  on_markdown_lsp_definition?: (
    file_path: string,
    line: number,
    character: number,
  ) => Promise<
    Array<{
      uri: string;
      range: {
        start_line: number;
        start_character: number;
        end_line: number;
        end_character: number;
      };
    }>
  >;
  on_markdown_lsp_definition_navigate?: (uri: string) => void;
  on_lsp_link_navigate?: (path: string) => void;
  on_lsp_link_open_url?: (url: string) => void;
  on_markdown_lsp_completion?: (
    file_path: string,
    line: number,
    character: number,
  ) => Promise<
    Array<{
      label: string;
      detail: string | null;
      insert_text: string | null;
      filter_text: string | null;
      text_edit_range: {
        start_line: number;
        start_character: number;
        end_line: number;
        end_character: number;
      } | null;
    }>
  >;
  get_markdown_lsp_completion_trigger_characters?: () => string[];
  on_markdown_lsp_inlay_hints?: (file_path: string) => Promise<
    Array<{
      position_line: number;
      position_character: number;
      label: string;
    }>
  >;
  on_markdown_lsp_code_actions?: (
    file_path: string,
    start_line: number,
    start_character: number,
    end_line: number,
    end_character: number,
  ) => Promise<
    Array<{
      title: string;
      kind: string | null;
      data: string | null;
      raw_json: string;
    }>
  >;
  on_markdown_lsp_code_action_resolve?: (action: {
    title: string;
    kind: string | null;
    data: string | null;
    raw_json: string;
  }) => void;
  on_lsp_code_actions?: (
    file_path: string,
    start_line: number,
    start_character: number,
    end_line: number,
    end_character: number,
  ) => Promise<
    Array<{
      title: string;
      kind: string | null;
      data: string | null;
      raw_json: string;
      source: string;
    }>
  >;
  on_lsp_code_action_resolve?: (action: {
    title: string;
    kind: string | null;
    data: string | null;
    raw_json: string;
    source: string;
  }) => void;
};

type EditorFlushResult = {
  note_id: NoteId;
  markdown: MarkdownText;
};

type EditorSessionEvents = Parameters<EditorPort["start_session"]>[0]["events"];

type SidePane = {
  get_editor: () => EditorService | null;
  is_focused: () => boolean;
};

export class EditorService {
  private session: EditorSession | null = null;
  private source_find: SourceFind | null = null;
  private source_find_request: SourceFindRequest | null = null;
  private host_root: HTMLDivElement | null = null;
  private active_note: OpenNoteState | null = null;
  private session_generation = 0;
  private transition: Promise<void> = Promise.resolve();
  private transition_depth = 0;
  private syntax_reveal_enabled = true;
  private native_link_hover_enabled = true;
  private native_wiki_suggest_enabled = true;
  private native_link_click_enabled = true;
  private toolbar_visibility: ToolbarVisibility | null = null;
  private side_pane: SidePane | null = null;

  constructor(
    private readonly editor_port: EditorPort,
    private readonly vault_store: VaultStore,
    private readonly editor_store: EditorStore,
    private readonly op_store: OpStore,
    private readonly callbacks: EditorServiceCallbacks,
    private readonly search_service?: SearchService,
    private readonly outline_store?: OutlineStore,
    private readonly assets_port?: AssetsPort,
    private readonly tag_port?: TagPort,
    private readonly reference_store?: { library_items: CslItem[] },
    private readonly notes_port?: NotesPort,
    private readonly notes_store?: NotesStore,
    private readonly bases_store?: BasesStore,
  ) {}

  set_side_pane(side_pane: SidePane) {
    this.side_pane = side_pane;
  }

  focused_editor(): EditorService {
    const side_editor = this.side_pane?.get_editor();
    return side_editor && this.side_pane?.is_focused() ? side_editor : this;
  }

  private editor_showing(note_id: NoteId): EditorService | null | undefined {
    return [this.focused_editor(), this, this.side_pane?.get_editor()].find(
      (editor) => editor?.get_open_note()?.meta.id === note_id,
    );
  }

  get_open_note(): OpenNoteState | null {
    return this.editor_store.open_note;
  }

  get_live_markdown(): MarkdownText | null {
    const open_note = this.editor_store.open_note;
    if (!open_note) return null;
    if (this.is_source_only()) {
      this.editor_store.source_pending_flush?.();
      return this.editor_store.open_note?.markdown ?? open_note.markdown;
    }
    this.flush_pending_source_edit();
    if (this.active_note?.meta.id !== open_note.meta.id) {
      return open_note.markdown;
    }
    return as_markdown_text(this.session?.get_markdown() ?? open_note.markdown);
  }

  is_mounted(): boolean {
    return this.host_root !== null && this.session !== null;
  }

  get_editor_view(): import("prosemirror-view").EditorView | null {
    return this.session?.get_view?.() ?? null;
  }

  async mount(args: {
    root: HTMLDivElement;
    note: OpenNoteState;
  }): Promise<void> {
    this.host_root = args.root;
    this.active_note = args.note;

    this.op_store.start("editor.mount", Date.now());
    try {
      await this.recreate_session();
      this.editor_store.session_revision++;
      this.focus();
      this.op_store.succeed("editor.mount");
    } catch (error) {
      log.error("Editor mount failed", { error });
      this.op_store.fail("editor.mount", error_message(error));
    }
  }

  unmount() {
    this.invalidate_session_generation();
    void this.enqueue_transition(() => {
      this.teardown_session();
    });
    this.host_root = null;
    this.active_note = null;
    this.editor_store.session_revision++;
  }

  set_active_note(note: OpenNoteState): void {
    this.active_note = note;
  }

  open_buffer(
    note: OpenNoteState,
    restore_policy: BufferRestorePolicy = "reuse_cache",
    restore_cursor_offset?: number,
  ): void {
    this.active_note = note;

    if (!this.host_root || !this.session) return;

    this.session.open_buffer({
      note_path: note.meta.path,
      vault_id: this.vault_store.vault?.id ?? null,
      initial_markdown: note.markdown,
      ...(note.is_dirty ? { is_dirty: true } : {}),
      restore_policy,
      ...(restore_cursor_offset !== undefined ? { restore_cursor_offset } : {}),
    });
    this.focus();
  }

  rename_buffer(old_note_path: NotePath, new_note_path: NotePath) {
    if (this.active_note?.meta.path === old_note_path) {
      const name = note_name_from_path(new_note_path);
      this.active_note = {
        ...this.active_note,
        meta: {
          ...this.active_note.meta,
          id: new_note_path,
          path: new_note_path,
          name,
          title: name,
        },
      };
    }
    this.session?.rename_buffer(old_note_path, new_note_path);
  }

  // The session reuses the renamed buffer only when its markdown equals the
  // store markdown, so the flush must run first and nothing may await between
  // the three steps.
  repath_open_note(old_note_path: NotePath, new_note_path: NotePath) {
    if (this.editor_store.open_note?.meta.path !== old_note_path) return;
    this.flush();
    this.rename_buffer(old_note_path, new_note_path);
    this.editor_store.update_open_note_path(new_note_path);
  }

  // Without a note the text goes to the pane that has the focus.
  insert_text(text: string, note_id?: NoteId) {
    const editor = note_id
      ? this.editor_showing(note_id)
      : this.focused_editor();
    editor?.insert_text_here(text);
  }

  private insert_text_here(text: string) {
    const open_note = this.editor_store.open_note;
    if (!open_note) return;
    const source_view = this.source_view_for_insert();
    if (source_view) {
      source_view.dispatch(source_view.state.replaceSelection(text), {
        scrollIntoView: true,
      });
      source_view.focus();
    } else {
      this.flush_pending_source_edit();
      this.session?.insert_text_at_cursor(text);
    }
    this.editor_store.set_dirty(open_note.meta.id, true);
  }

  // The visual document is hidden and older in source mode, so an insert there
  // would publish that older text over the source text.
  private source_view_for_insert() {
    const source_view = this.editor_store.source_view_getter?.() ?? null;
    if (this.is_source_only()) return source_view;
    return this.editor_store.split_view && source_view?.hasFocus
      ? source_view
      : null;
  }

  get_ai_context(): EditorAiContext | null {
    const open_note = this.editor_store.open_note;
    if (!open_note) return null;

    const markdown =
      this.session && this.editor_store.editor_mode === "visual"
        ? as_markdown_text(this.session.get_markdown())
        : open_note.markdown;

    if (markdown !== open_note.markdown) {
      this.editor_store.set_markdown(open_note.meta.id, markdown);
    }

    const selection =
      this.editor_store.editor_mode === "source"
        ? this.editor_store.selection
        : this.resolve_visual_selection();

    return {
      note_id: open_note.meta.id,
      note_path: open_note.meta.path,
      note_title: open_note.meta.title || open_note.meta.name,
      markdown,
      selection,
    };
  }

  apply_ai_output(
    target: "selection" | "full_note",
    output: string,
    selection: EditorSelectionSnapshot | null,
  ): boolean {
    const open_note = this.editor_store.open_note;
    if (!open_note) return false;

    if (target === "selection") {
      if (this.editor_store.editor_mode === "source") {
        if (!selection || selection.start === null || selection.end === null) {
          return false;
        }

        const next_markdown = `${open_note.markdown.slice(0, selection.start)}${output}${open_note.markdown.slice(selection.end)}`;
        this.editor_store.set_markdown(
          open_note.meta.id,
          as_markdown_text(next_markdown),
        );
        this.editor_store.set_dirty(open_note.meta.id, true);
        this.editor_store.set_selection(open_note.meta.id, {
          text: output,
          start: selection.start,
          end: selection.start + output.length,
        });
        return true;
      }

      if (this.session?.replace_selection) {
        this.session.replace_selection(output);
        this.editor_store.set_dirty(open_note.meta.id, true);
        return true;
      }

      if (this.session) {
        this.session.insert_text_at_cursor(output);
        this.editor_store.set_dirty(open_note.meta.id, true);
        return true;
      }

      return false;
    }

    if (this.session && this.editor_store.editor_mode === "visual") {
      this.sync_visual_from_markdown_undoable(output);
    }
    this.editor_store.set_markdown(open_note.meta.id, as_markdown_text(output));
    this.editor_store.set_dirty(open_note.meta.id, true);
    this.editor_store.set_selection(open_note.meta.id, null);
    return true;
  }

  // saved_content is the bytes a write put on disk. The session takes it as its
  // baseline but is not the dirty authority for it: in source and split modes
  // the ProseMirror doc is deliberately stale, so only flush() knows which
  // surface owns the live document. Re-dirty from that surface rather than let
  // the buffer go clean over content that was never written.
  mark_clean(saved_content?: string) {
    this.session?.mark_clean(
      saved_content ?? this.editor_store.open_note?.markdown,
    );
    if (saved_content === undefined) return;

    const live = this.flush();
    if (live && live.markdown !== saved_content) {
      this.editor_store.set_dirty(live.note_id, true);
    }
  }

  mark_clean_from_editor() {
    this.session?.mark_clean();
  }

  sync_visual_from_markdown(markdown: string) {
    if (!this.session) return;
    const current = this.session.get_markdown();
    if (current === markdown) return;
    this.session.set_markdown(markdown);
  }

  // All edits of one stay in source mode are one undo step of the visual
  // document, in time order with the steps before and after it.
  take_source_edit(markdown: string) {
    if (!this.session || this.session.get_markdown() === markdown) return;
    this.session.set_markdown(markdown, { undoable: true });
  }

  sync_visual_from_markdown_undoable(markdown: string) {
    // In source mode the visual doc is behind the note, so an undoable step
    // from it would hold the source edits and Ctrl+Z would take them back.
    if (this.is_visual_behind_source() || !this.session?.replace_doc_undoable) {
      this.sync_visual_from_markdown(markdown);
      return;
    }
    const current = this.session.get_markdown();
    if (current === markdown) return;
    this.session.replace_doc_undoable(markdown);
  }

  replace_markdown_undoable(markdown: string) {
    this.sync_visual_from_markdown_undoable(markdown);
    const open_note = this.editor_store.open_note;
    if (!open_note) return;
    this.editor_store.set_markdown(
      open_note.meta.id,
      as_markdown_text(markdown),
    );
    this.sync_source_from_markdown(markdown);
    this.editor_store.set_dirty(open_note.meta.id, true);
  }

  // A save reads the source pane, which takes a store change only at the next
  // effect run.
  sync_source_from_markdown(markdown: string) {
    const source_view = this.editor_store.source_view_getter?.();
    if (!source_view) return;
    const changes = compute_text_change(
      source_view.state.doc.toString(),
      markdown,
    );
    if (changes) source_view.dispatch({ changes });
  }

  private is_visual_behind_source(): boolean {
    return (
      this.editor_store.editor_mode === "source" &&
      !this.editor_store.split_view
    );
  }

  sync_visual_from_markdown_diff(markdown: string): boolean {
    if (!this.session?.apply_markdown_diff) return false;
    return this.session.apply_markdown_diff(markdown);
  }

  is_document_shared(): boolean {
    return this.session?.is_document_shared?.() ?? false;
  }

  flush_shared_document() {
    this.session?.flush_shared_document?.();
  }

  publish_visual_edit() {
    if (this.editor_store.split_view) this.session?.get_markdown();
  }

  private has_source_surface(): boolean {
    return (
      (this.editor_store.editor_mode === "source" ||
        this.editor_store.split_view) &&
      this.editor_store.source_pending_flush !== null
    );
  }

  private flush_pending_source_edit() {
    if (!this.has_source_surface()) return;
    if (!this.editor_store.source_pending_flush?.()) return;
    this.sync_visual_with_store_markdown();
  }

  private catch_up_visual_with_source() {
    if (!this.has_source_surface()) return;
    this.editor_store.source_pending_flush?.();
    this.sync_visual_with_store_markdown();
  }

  private sync_visual_with_store_markdown() {
    const open_note = this.editor_store.open_note;
    if (open_note) this.sync_visual_from_markdown_diff(open_note.markdown);
  }

  flush(): EditorFlushResult | null {
    if (!this.active_note) return null;

    const mode = this.editor_store.editor_mode;
    if (
      (mode === "source" || this.editor_store.split_view) &&
      this.editor_store.source_content_getter !== null
    ) {
      const markdown = this.editor_store.source_content_getter();
      this.editor_store.set_markdown(
        this.active_note.meta.id,
        as_markdown_text(markdown),
      );
    } else if (this.session && mode === "visual") {
      const markdown = this.session.get_markdown();
      this.editor_store.set_markdown(
        this.active_note.meta.id,
        as_markdown_text(markdown),
      );
    }

    const open_note = this.editor_store.open_note;
    if (!open_note) return null;

    return {
      note_id: this.active_note.meta.id,
      markdown: open_note.markdown,
    };
  }

  // host_root's direct parent is not the scroller in non-split visual mode
  // (.NoteEditor owns overflow-y there; .NoteEditor__split-pane in split mode),
  // so walk up to the first scrollable ancestor.
  private resolve_scroll_container(): HTMLElement | null {
    return find_scroll_container(this.host_root?.parentElement ?? null);
  }

  get_scroll_fraction(): number {
    const container = this.resolve_scroll_container();
    if (!container) return 0;
    const max_scroll = container.scrollHeight - container.clientHeight;
    return max_scroll > 0 ? container.scrollTop / max_scroll : 0;
  }

  get_position() {
    const { cursor, cursor_offset } = this.editor_store;
    return {
      scroll_fraction: this.get_scroll_fraction(),
      cursor,
      cursor_offset,
      markdown_cursor_offset: this.is_source_only()
        ? cursor_offset
        : this.get_cursor_markdown_offset(),
    };
  }

  set_scroll_fraction(fraction: number) {
    if (fraction < 0) return;
    let frames = 0;
    const apply = () => {
      const container = this.resolve_scroll_container();
      if (!container) return;
      if (fraction === 0) {
        container.scrollTop = 0;
        return;
      }
      const max_scroll = container.scrollHeight - container.clientHeight;
      if (max_scroll > 0) {
        container.scrollTop = Math.round(fraction * max_scroll);
      } else if (frames++ < 8) {
        requestAnimationFrame(apply);
      }
    };
    requestAnimationFrame(apply);
  }

  focus() {
    this.session?.focus();
  }

  scroll_cursor_into_view() {
    this.session?.scroll_cursor_into_view?.();
  }

  trigger_hover_at_cursor(): void {
    this.session?.trigger_hover_at_cursor?.();
  }

  async lsp_hover(
    line: number,
    character: number,
  ): Promise<{ contents: string | null } | null> {
    const note = this.active_note;
    if (!note || is_draft_note_path(note.meta.path)) return null;
    return (
      this.callbacks.on_markdown_lsp_hover?.(note.meta.path, line, character) ??
      null
    );
  }

  async lsp_completion(
    line: number,
    character: number,
  ): Promise<
    Array<{
      label: string;
      detail: string | null;
      insert_text: string | null;
      filter_text: string | null;
      text_edit_range: {
        start_line: number;
        start_character: number;
        end_line: number;
        end_character: number;
      } | null;
    }>
  > {
    const note = this.active_note;
    if (!note || is_draft_note_path(note.meta.path)) return [];
    return (
      this.callbacks.on_markdown_lsp_completion?.(
        note.meta.path,
        line,
        character,
      ) ?? []
    );
  }

  get lsp_completion_trigger_characters(): string[] {
    return (
      this.callbacks.get_markdown_lsp_completion_trigger_characters?.() ?? []
    );
  }

  get callbacks_have_lsp_hover(): boolean {
    return this.callbacks.on_markdown_lsp_hover != null;
  }

  get callbacks_have_lsp_completion(): boolean {
    return this.callbacks.on_markdown_lsp_completion != null;
  }

  close_buffer(note_path: NotePath) {
    this.session?.close_buffer(note_path);
  }

  get_selection_range(): FindSelection | null {
    if (this.is_source_only()) {
      const source_view = this.source_only_view();
      return source_view ? get_source_selection(source_view) : null;
    }
    return this.session?.get_selection_range?.() ?? null;
  }

  update_find_state(
    query: string,
    selected_index: number,
    options: FindOptions,
    on_matches_change?: FindMatchesListener,
  ): number {
    if (this.is_source_only()) {
      return this.update_source_find({
        query,
        selected_index,
        options,
        on_matches_change,
      });
    }
    this.clear_source_find();
    return (
      this.session?.update_find_state?.(
        query,
        selected_index,
        options,
        on_matches_change,
      ) ?? 0
    );
  }

  // The source editor mounts and changes without a new find request; this
  // brings the matches up to its current text.
  refresh_source_find() {
    const request = this.source_find_request;
    const source_view = this.source_only_view();
    if (!request || !source_view) return;
    if (this.source_find?.view === source_view) {
      this.source_find.refresh();
      return;
    }
    this.source_find = new SourceFind(source_view, request);
    this.source_find.publish();
  }

  private update_source_find(request: SourceFindRequest): number {
    // The hidden visual session would otherwise keep reporting its own
    // matches to the listener it was last given.
    if (!this.source_find_request) this.clear_visual_find(request.options);
    if (!request.query) {
      this.clear_source_find();
      return 0;
    }

    this.source_find_request = request;
    const source_view = this.source_only_view();
    if (!source_view) return 0;
    if (this.source_find?.view === source_view) {
      return this.source_find.update(request);
    }
    this.source_find = new SourceFind(source_view, request);
    return this.source_find.match_count;
  }

  private clear_visual_find(options: FindOptions) {
    this.session?.update_find_state?.("", 0, options, () => undefined);
  }

  private clear_source_find() {
    this.source_find = null;
    this.source_find_request = null;
  }

  private active_source_find(): SourceFind | null {
    this.refresh_source_find();
    return this.source_only_view() ? this.source_find : null;
  }

  replace_at_match(
    match_index: number,
    replacement: string,
  ): FindReplaceResult {
    const target = this.is_source_only()
      ? this.active_source_find()?.replace_at(match_index, replacement)
      : this.session?.replace_at_match?.(match_index, replacement);
    return target ?? { match_count: 0, selected_index: 0 };
  }

  replace_all_matches(replacement: string): FindReplaceResult {
    const target = this.is_source_only()
      ? this.active_source_find()?.replace_all(replacement)
      : this.session?.replace_all_matches?.(replacement);
    return target ?? { match_count: 0, selected_index: 0 };
  }

  get_markdown(): string {
    return this.session?.get_markdown() ?? "";
  }

  get_cursor_markdown_offset(): number {
    return this.session?.get_cursor_markdown_offset?.() ?? 0;
  }

  set_cursor_from_markdown_offset(offset: number) {
    this.session?.set_cursor_from_markdown_offset?.(offset);
  }

  get_cursor_block_anchor(): import("$lib/features/editor/adapters/cursor_offset_mapper").BlockAnchor {
    return (
      this.session?.get_cursor_block_anchor?.() ?? {
        block_index: 0,
        offset_in_block: 0,
      }
    );
  }

  set_cursor_from_block_anchor(
    anchor: import("$lib/features/editor/adapters/cursor_offset_mapper").BlockAnchor,
  ) {
    this.session?.set_cursor_from_block_anchor?.(anchor);
  }

  scroll_to_position(pos: number) {
    this.session?.scroll_to_position?.(pos);
  }

  // The outline store refreshes only on structural change, so a stored
  // position can lag the document; the session resolves the live one.
  heading_position(heading: OutlineHeading): number {
    return this.session?.heading_position?.(heading.id) ?? heading.pos;
  }

  // Source-only mode hides the visual editor, and its headings carry
  // markdown line numbers, so geometry comes from the CodeMirror view.
  private is_source_only(): boolean {
    return (
      this.editor_store.editor_mode === "source" &&
      !this.editor_store.split_view
    );
  }

  private source_only_view() {
    if (!this.is_source_only()) return null;
    return this.editor_store.source_view_getter?.() ?? null;
  }

  heading_scroll_container(): HTMLElement | null {
    if (!this.is_source_only()) return this.resolve_scroll_container();
    return this.source_only_view()?.scrollDOM ?? null;
  }

  measure_heading_tops(headings: OutlineHeading[]): number[] {
    if (!this.is_source_only()) {
      const container = this.resolve_scroll_container();
      return container ? measure_rendered_heading_tops(container) : [];
    }
    const source_view = this.source_only_view();
    if (!source_view) return [];
    return measure_source_line_tops(
      source_view,
      headings.map((h) => h.pos),
    );
  }

  scroll_to_heading(heading: OutlineHeading) {
    const source_view = this.source_only_view();
    if (source_view) {
      scroll_source_to_line(source_view, heading.pos);
      return;
    }
    this.scroll_to_position(this.heading_position(heading));
  }

  /** `line` is a 0-based markdown line, the index's own section coordinate. */
  scroll_to_line(line: number) {
    this.editor_store.set_pending_line_scroll(line);
    this.show_pending_place();
  }

  // A new session reports its outline while it starts, before it can scroll. So
  // the place waits for the session and for the outline of its note.
  private show_pending_place() {
    const outline = this.outline_store;
    if (
      !outline ||
      !this.session ||
      outline.note_path !== this.get_active_note_path()
    ) {
      return;
    }

    const fragment = this.editor_store.pending_heading_fragment;
    if (fragment) {
      this.editor_store.set_pending_heading_fragment(null);
      const pos = this.resolve_fragment_position(fragment);
      if (pos !== null) this.scroll_to_position(pos);
    }

    const line = this.editor_store.pending_line_scroll;
    if (line !== null) {
      this.editor_store.set_pending_line_scroll(null);
      this.scroll_markdown_line_into_view(line);
    }
  }

  private scroll_markdown_line_into_view(line: number) {
    const markdown = this.session?.get_markdown();
    if (!markdown) return;
    this.set_cursor_from_markdown_offset(
      md_offset_from_line_character(markdown, line, 0),
    );
    this.scroll_cursor_into_view();
  }

  scroll_to_heading_fragment(fragment: string) {
    this.editor_store.set_pending_heading_fragment(fragment);
    this.show_pending_place();
  }

  private resolve_fragment_position(fragment: string): number | null {
    if (fragment.startsWith("^")) {
      return (
        this.session?.find_block_anchor_position?.(fragment.slice(1)) ?? null
      );
    }
    const heading = this.outline_store?.find_heading_by_fragment(fragment);
    return heading ? this.heading_position(heading) : null;
  }

  set_editable(editable: boolean) {
    this.session?.set_editable?.(editable);
  }

  set_spellcheck(enabled: boolean) {
    this.session?.set_spellcheck?.(enabled);
  }

  async set_syntax_reveal(enabled: boolean) {
    if (this.syntax_reveal_enabled === enabled) return;
    this.syntax_reveal_enabled = enabled;

    if (this.is_mounted()) {
      await this.recreate_session();
    }
  }

  async set_native_feature_flags(flags: {
    native_link_hover_enabled: boolean;
    native_wiki_suggest_enabled: boolean;
    native_link_click_enabled: boolean;
  }) {
    const changed =
      this.native_link_hover_enabled !== flags.native_link_hover_enabled ||
      this.native_wiki_suggest_enabled !== flags.native_wiki_suggest_enabled ||
      this.native_link_click_enabled !== flags.native_link_click_enabled;

    this.native_link_hover_enabled = flags.native_link_hover_enabled;
    this.native_wiki_suggest_enabled = flags.native_wiki_suggest_enabled;
    this.native_link_click_enabled = flags.native_link_click_enabled;

    if (changed && this.is_mounted()) {
      await this.recreate_session();
    }
  }

  update_visual_editor_diagnostics(diagnostics: Diagnostic[]) {
    this.session?.update_diagnostics?.(diagnostics);
  }

  update_visual_editor_ambient_anchors(notices: AmbientNotice[]) {
    this.session?.update_ambient_anchors?.(notices);
  }

  toggle_heading_fold(pos?: number) {
    this.session?.toggle_heading_fold?.(pos);
  }

  collapse_all_heading_folds() {
    this.session?.collapse_all_heading_folds?.();
  }

  expand_all_heading_folds() {
    this.session?.expand_all_heading_folds?.();
  }

  turn_into(target: string, attrs?: Record<string, unknown>) {
    this.session?.turn_into?.(target, attrs);
  }

  turn_into_at(
    target: string,
    attrs: Record<string, unknown> | undefined,
    pos: number,
  ) {
    this.session?.turn_into_at?.(target, attrs, pos);
  }

  unwrap_callout() {
    this.session?.unwrap_callout?.();
  }

  edit_link(): boolean {
    return this.session?.edit_link?.() ?? false;
  }

  duplicate_block() {
    this.session?.duplicate_block?.();
  }

  delete_block() {
    this.session?.delete_block?.();
  }

  duplicate_block_at(pos: number) {
    this.session?.duplicate_block_at?.(pos);
  }

  delete_block_at(pos: number) {
    this.session?.delete_block_at?.(pos);
  }

  block_pos_at_coords(
    x: number,
    y: number,
    target?: Element | null,
  ): number | null {
    return this.session?.block_pos_at_coords?.(x, y, target) ?? null;
  }

  insert_block_at(pos: number | null, placement: BlockPlacement) {
    this.session?.insert_block_at?.(pos, placement);
  }

  ensure_block_id_at(pos: number | null): string | null {
    return this.session?.ensure_block_id_at?.(pos) ?? null;
  }

  block_supports_id_at(pos: number): boolean {
    return this.session?.block_supports_id_at?.(pos) ?? false;
  }

  batch_turn_into(
    target: string,
    attrs: Record<string, unknown> | undefined,
    positions: Set<number>,
  ) {
    this.session?.batch_turn_into?.(target, attrs, positions);
  }

  copy_blocks_payload(positions: Set<number>): RichClipboardPayload | null {
    return this.session?.copy_blocks_payload?.(positions) ?? null;
  }

  selection_at_coords(x: number, y: number): boolean {
    return this.session?.selection_at_coords?.(x, y) ?? false;
  }

  copy_selection_payload(): RichClipboardPayload | null {
    return this.session?.copy_selection_payload?.() ?? null;
  }

  delete_selection() {
    this.session?.delete_selection?.();
  }

  paste_payload(payload: RichClipboardPayload, at?: { x: number; y: number }) {
    this.session?.paste_payload?.(payload, at);
  }

  batch_duplicate(positions: Set<number>) {
    this.session?.batch_duplicate?.(positions);
  }

  batch_delete(positions: Set<number>) {
    this.session?.batch_delete?.(positions);
  }

  get_block_selection(): Set<number> {
    return this.session?.get_block_selection?.() ?? new Set();
  }

  clear_block_selection() {
    this.session?.clear_block_selection?.();
  }

  update_task_checkbox(
    line_number: number,
    status: "todo" | "doing" | "done",
  ): boolean {
    return this.session?.update_task_checkbox?.(line_number, status) ?? false;
  }

  set_toolbar_visibility(mode: ToolbarVisibility) {
    this.toolbar_visibility = mode;
    this.session?.set_toolbar_visibility?.(mode);
  }

  private resolve_visual_selection(): EditorSelectionSnapshot | null {
    const text = this.session?.get_selected_text?.();
    if (!text || text.trim() === "") return null;
    return {
      text,
      start: null,
      end: null,
    };
  }

  private next_session_generation(): number {
    this.session_generation += 1;
    return this.session_generation;
  }

  private invalidate_session_generation() {
    this.session_generation += 1;
  }

  private is_generation_current(generation: number): boolean {
    return generation === this.session_generation;
  }

  private get_active_note_id(): NoteId | null {
    return this.active_note?.meta.id ?? null;
  }

  private get_active_note_path(): NotePath | null {
    return this.active_note?.meta.path ?? null;
  }

  private with_active_note_id(
    generation: number,
    fn: (id: NoteId) => void,
  ): void {
    if (!this.is_generation_current(generation)) return;
    const id = this.get_active_note_id();
    if (!id) return;
    fn(id);
  }

  private with_active_note_identity(
    generation: number,
    fn: (id: NoteId, path: NotePath) => void,
  ): void {
    if (!this.is_generation_current(generation)) return;
    const id = this.get_active_note_id();
    const path = this.get_active_note_path();
    if (!id || !path) return;
    fn(id, path);
  }

  refresh_session_links(): void {
    this.session?.refresh_session_links?.();
  }

  private map_wiki_suggestions(
    results: Awaited<
      ReturnType<
        NonNullable<EditorService["search_service"]>["suggest_wiki_links"]
      >
    >["results"],
  ) {
    return results.map((result_item) => {
      if (result_item.kind === "session") {
        return {
          kind: "existing" as const,
          title: `◈ ${result_item.title}`,
          path: `◈ ${result_item.id}`,
        };
      }
      if (result_item.kind === "planned") {
        return {
          kind: "planned" as const,
          title: note_name_from_path(result_item.target_path),
          path: result_item.target_path,
          ref_count: result_item.ref_count,
        };
      }
      return {
        kind: "existing" as const,
        title: result_item.note.name,
        path: result_item.note.path,
      };
    });
  }

  private handle_wiki_suggest_query(
    generation: number,
    event: WikiQueryEvent,
  ): void {
    if (!this.is_generation_current(generation)) return;
    const search_service = this.search_service;
    if (!search_service) return;

    if (event.kind === "note") {
      void search_service.suggest_wiki_links(event.query).then((result) => {
        if (!this.is_generation_current(generation)) return;
        if (result.status === "stale") return;
        if (result.status !== "success") {
          this.session?.set_wiki_suggestions?.([]);
          return;
        }

        this.session?.set_wiki_suggestions?.(
          this.map_wiki_suggestions(result.results),
        );
      });
    } else if (event.kind === "block") {
      void this.handle_block_suggest(
        generation,
        event.note_name,
        event.block_query,
      );
    } else {
      void this.handle_heading_suggest(
        generation,
        event.note_name,
        event.heading_query,
      );
    }
  }

  private async handle_heading_suggest(
    generation: number,
    note_name: string | null,
    heading_query: string,
  ): Promise<void> {
    const search_service = this.search_service;
    if (!search_service) return;

    const vault_id = this.vault_store.active_vault_id;
    if (!vault_id) return;

    let resolved_path: string | null = null;

    if (note_name === null) {
      resolved_path = this.get_active_note_path();
    } else {
      const source_path = this.get_active_note_path();
      if (!source_path) return;
      resolved_path = await search_service.resolve_wiki_link(
        source_path,
        note_name,
      );
    }

    if (!resolved_path) {
      this.session?.set_heading_suggestions?.([]);
      return;
    }
    if (!this.is_generation_current(generation)) return;

    const headings = await search_service.get_note_headings(
      vault_id,
      resolved_path,
    );
    if (!this.is_generation_current(generation)) return;

    const query_lower = heading_query.toLowerCase();
    const filtered = headings.filter((h) =>
      h.text.toLowerCase().includes(query_lower),
    );

    this.session?.set_heading_suggestions?.(filtered);
  }

  private async handle_block_suggest(
    generation: number,
    note_name: string | null,
    block_query: string,
  ): Promise<void> {
    const search_service = this.search_service;
    if (!search_service) return;
    if (!this.notes_port) return;

    const vault_id = this.vault_store.active_vault_id;
    if (!vault_id) return;

    let resolved_path: string | null = null;
    if (note_name === null) {
      resolved_path = this.get_active_note_path();
    } else {
      const source_path = this.get_active_note_path();
      if (!source_path) return;
      resolved_path = await search_service.resolve_wiki_link(
        source_path,
        note_name,
      );
    }

    if (!resolved_path) {
      this.session?.set_block_suggestions?.([]);
      return;
    }
    if (!this.is_generation_current(generation)) return;

    try {
      const note_path = as_note_path(resolved_path);
      const markdown = this.callbacks.read_note_markdown
        ? await this.callbacks.read_note_markdown(note_path)
        : (await this.notes_port.read_note(vault_id, note_path)).markdown;
      if (!this.is_generation_current(generation)) return;
      if (markdown === null) return;

      const blocks = collect_addressable_blocks(markdown, resolved_path);
      const query_lower = block_query.toLowerCase();
      const filtered = blocks.filter(
        (b) =>
          b.block_id?.toLowerCase().includes(query_lower) ||
          b.text.toLowerCase().includes(query_lower),
      );

      this.session?.set_block_suggestions?.(filtered);
    } catch {
      this.session?.set_block_suggestions?.([]);
    }
  }

  private async handle_block_suggest_accept(
    suggestion: BlockSuggestion,
  ): Promise<string | null> {
    const notes_port = this.notes_port;
    const vault_id = this.vault_store.active_vault_id;
    if (!notes_port || !vault_id) return null;

    const note_path = as_note_path(suggestion.note_path);
    const markdown = this.callbacks.read_note_markdown
      ? await this.callbacks.read_note_markdown(note_path)
      : (await notes_port.read_note(vault_id, note_path)).markdown;
    if (markdown === null) return null;
    const mint = resolve_block_mint(markdown, suggestion);
    if (!mint) return null;
    if (!mint.changed) return mint.block_id;
    const committed = this.callbacks.commit_note_markdown
      ? await this.callbacks.commit_note_markdown(
          note_path,
          as_markdown_text(markdown),
          as_markdown_text(mint.markdown),
        )
      : false;
    if (!committed) return null;
    return mint.block_id;
  }

  private handle_image_suggest_query(generation: number, query: string): void {
    if (!this.is_generation_current(generation)) return;
    const assets_port = this.assets_port;
    if (!assets_port) return;
    const vault_id = this.vault_store.active_vault_id;
    if (!vault_id) return;

    void assets_port.search_assets(vault_id, query, 20).then((paths) => {
      if (!this.is_generation_current(generation)) return;
      this.session?.set_image_suggestions?.(
        paths.map((p) => ({
          path: p,
          name: p.split("/").at(-1) ?? p,
        })),
      );
    });
  }

  private handle_tag_suggest_query(generation: number, query: string): void {
    if (!this.is_generation_current(generation)) return;
    const tag_port = this.tag_port;
    if (!tag_port) return;
    const vault_id = this.vault_store.active_vault_id;
    if (!vault_id) return;

    void tag_port.list_all_tags(vault_id).then((tags) => {
      if (!this.is_generation_current(generation)) return;
      const tag_map = new Map(tags.map((t) => [t.tag, t]));
      const ranked = rank_tags(query, Array.from(tag_map.keys()), 20);
      const matched = ranked.flatMap((m) => {
        const entry = tag_map.get(m.tag);
        return entry ? [entry] : [];
      });
      const ordered = [
        ...matched.filter((t) => t.promoted),
        ...matched.filter((t) => !t.promoted),
      ];
      this.session?.set_tag_suggestions?.(ordered);
    });
  }

  // note_names come from the search index (path-only, zero file reads) so the
  // list is always fresh — no memo or invalidation needed
  private async build_dsl_context(vault_id: VaultId): Promise<DslContext> {
    const tag_port = this.tag_port;
    const notes_port = this.notes_port;
    const [tags, note_names, folders] = await Promise.all([
      tag_port?.list_all_tags(vault_id) ?? Promise.resolve([]),
      this.search_service?.list_all_note_names() ?? Promise.resolve([]),
      notes_port?.list_folders(vault_id) ?? Promise.resolve([]),
    ]);
    return {
      tags: tags.filter((t) => t.promoted).map((t) => t.tag),
      note_names,
      folder_paths: folders,
      // frontmatter keys from the bases property index
      property_names:
        this.bases_store?.available_properties.map((p) => p.name) ?? [],
    };
  }

  private handle_dsl_suggest_query(
    generation: number,
    language: DslLanguage,
    query: string,
  ): void {
    if (!this.is_generation_current(generation)) return;
    const vault_id = this.vault_store.active_vault_id;
    if (!vault_id) return;

    void this.build_dsl_context(vault_id).then((ctx) => {
      if (!this.is_generation_current(generation)) return;
      const result = DSL_SUGGESTERS[language](query, ctx);
      this.session?.set_dsl_suggestions?.(
        language,
        result.items.slice(0, 20),
        result.from,
      );
    });
  }

  private handle_cite_suggest_query(query: string): void {
    const reference_store = this.reference_store;
    if (!reference_store) return;

    const all = reference_store.library_items;
    const items: CiteSuggestionItem[] = [];
    for (const item of all) {
      if (query && !match_query(item, query)) continue;
      items.push({
        citekey: item.id,
        title: item.title ?? "",
        authors: format_authors(item.author),
        year: String(extract_year(item) ?? ""),
      });
      if (items.length >= 20) break;
    }

    this.session?.set_cite_suggestions?.(items);
  }

  private handle_cite_accept(citekey: string): void {
    const reference_store = this.reference_store;
    if (!reference_store) return;

    const item = reference_store.library_items.find((i) => i.id === citekey);
    if (!item) return;

    const markdown = this.get_markdown();
    if (!markdown) return;

    const updated = sync_reference_to_markdown(markdown, item);
    if (updated !== markdown) this.replace_markdown_undoable(updated);
  }

  private handle_at_palette_note_query(
    generation: number,
    query: string,
    markdown_only: boolean,
  ): void {
    if (!this.is_generation_current(generation)) return;
    const search_service = this.search_service;
    if (!search_service) return;

    void search_service.suggest_wiki_links(query).then((result) => {
      if (!this.is_generation_current(generation)) return;
      if (result.status === "stale" || result.status !== "success") {
        this.session?.set_at_palette_suggestions?.("notes", []);
        return;
      }
      const filtered = markdown_only
        ? result.results.filter(
            (r) =>
              r.kind === "planned" ||
              (r.kind === "existing" && r.note.file_type === null),
          )
        : result.results;
      const ranked = rank_note_suggestions(
        query,
        this.map_wiki_suggestions(filtered),
      );
      const items: AtPaletteItem[] = ranked.map((r) => ({
        category: "notes" as const,
        title: r.title,
        path: r.path,
        kind: r.kind,
        ref_count: r.ref_count,
      }));
      this.session?.set_at_palette_suggestions?.("notes", items);
    });
  }

  private handle_at_palette_recents_query(query: string): void {
    const notes_store = this.notes_store;
    if (!notes_store) return;

    const items: AtPaletteItem[] = collect_recent_notes(
      notes_store.recent_notes,
      notes_store.notes,
      query,
      AT_PALETTE_RECENTS_LIMIT,
    ).map((note) => ({
      category: "recents" as const,
      title: note.title || note.name,
      path: note.path,
    }));

    this.session?.set_at_palette_suggestions?.("recents", items);
  }

  private handle_at_palette_heading_query(
    generation: number,
    heading_query: string,
  ): void {
    if (!this.is_generation_current(generation)) return;
    const search_service = this.search_service;
    if (!search_service) return;

    void search_service
      .search_headings_matching(heading_query, 20)
      .then((matches) => {
        if (!this.is_generation_current(generation)) return;
        const items: AtPaletteItem[] = matches.map((h) => ({
          category: "headings" as const,
          text: h.text,
          level: h.level,
          note_path: h.note_path,
        }));
        this.session?.set_at_palette_suggestions?.("headings", items);
      });
  }

  private handle_at_palette_tag_query(generation: number, query: string): void {
    if (!this.is_generation_current(generation)) return;
    const tag_port = this.tag_port;
    if (!tag_port) return;
    const vault_id = this.vault_store.active_vault_id;
    if (!vault_id) return;

    void tag_port.list_all_tags(vault_id).then((tags) => {
      if (!this.is_generation_current(generation)) return;
      const tag_map = new Map(
        tags.filter((t) => t.promoted).map((t) => [t.tag, t]),
      );
      const ranked = rank_tags(query, Array.from(tag_map.keys()), 20);
      const items: AtPaletteItem[] = ranked.flatMap((m) => {
        const entry = tag_map.get(m.tag);
        return entry
          ? [{ category: "tags" as const, tag: entry.tag, count: entry.count }]
          : [];
      });
      this.session?.set_at_palette_suggestions?.("tags", items);
    });
  }

  private handle_at_palette_cite_query(query: string): void {
    const reference_store = this.reference_store;
    if (!reference_store) return;

    const all = reference_store.library_items;
    const items: AtPaletteItem[] = [];
    for (const item of all) {
      if (query && !match_query(item, query)) continue;
      items.push({
        category: "references" as const,
        citekey: item.id,
        title: item.title ?? "",
        authors: format_authors(item.author),
        year: String(extract_year(item) ?? ""),
      });
      if (items.length >= 20) break;
    }
    this.session?.set_at_palette_suggestions?.("references", items);
  }

  private create_session_events(generation: number): EditorSessionEvents {
    const events: EditorSessionEvents = {
      on_markdown_change: (markdown: string) => {
        this.with_active_note_id(generation, (id) => {
          this.editor_store.set_markdown(id, as_markdown_text(markdown));
          this.editor_store.set_doc_ahead_of_snapshot(false);
        });
      },
      on_doc_ahead_of_snapshot_change: (ahead: boolean) => {
        this.with_active_note_id(generation, () => {
          this.editor_store.set_doc_ahead_of_snapshot(ahead);
        });
      },
      on_dirty_state_change: (is_dirty: boolean) => {
        this.with_active_note_identity(generation, (id, path) => {
          this.editor_store.set_dirty(id, is_draft_note_path(path) || is_dirty);
        });
      },
      on_cursor_change: (cursor: CursorInfo) => {
        this.with_active_note_id(generation, (id) => {
          this.editor_store.set_cursor(id, cursor);
        });
      },
      on_selection_change: (selection: EditorSelectionSnapshot | null) => {
        this.with_active_note_id(generation, (id) => {
          this.editor_store.set_selection(id, selection);
        });
      },
      get_hotkey_label: (action_id) =>
        this.callbacks.get_hotkey_label?.(action_id) ?? null,
      resolve_session_link: (target) =>
        this.callbacks.resolve_session_link?.(target) ?? null,
      on_internal_link_click: (
        raw_path: string,
        base_note_path: string,
        source: InternalLinkSource,
        line?: number,
      ) => {
        if (!this.is_generation_current(generation)) return;
        // Positional callback: pass `line` only when a caller supplied one, so
        // every existing three-argument click keeps the call it always made.
        if (line === undefined) {
          this.callbacks.on_internal_link_click(
            raw_path,
            base_note_path,
            source,
          );
          return;
        }
        this.callbacks.on_internal_link_click(
          raw_path,
          base_note_path,
          source,
          line,
        );
      },
      on_external_link_click: (url: string) => {
        if (!this.is_generation_current(generation)) return;
        this.callbacks.on_external_link_click(url);
      },
      on_anchor_link_click: this.callbacks.on_anchor_link_click
        ? (fragment: string) => {
            if (!this.is_generation_current(generation)) return;
            this.callbacks.on_anchor_link_click?.(fragment);
          }
        : undefined,
      on_image_menu_action: (action_id, src) =>
        this.callbacks.on_image_menu_action?.(action_id, src),
      on_image_paste_requested: (image: PastedImagePayload) => {
        this.with_active_note_identity(generation, (id, path) => {
          this.callbacks.on_image_paste_requested(id, path, image);
        });
      },
      on_file_drop_requested: (file: PastedImagePayload) => {
        this.with_active_note_identity(generation, (id, path) => {
          this.callbacks.on_file_drop_requested(id, path, file);
        });
      },
    };

    if (this.callbacks.on_open_document) {
      const open_doc_cb = this.callbacks.on_open_document;
      events.on_open_document = (file_path: string, base_note_path: string) => {
        if (!this.is_generation_current(generation)) return;
        open_doc_cb(file_path, base_note_path);
      };
    }

    if (this.search_service) {
      events.on_wiki_suggest_query = (event: WikiQueryEvent) => {
        this.handle_wiki_suggest_query(generation, event);
      };
      events.on_block_suggest_accept = (item) =>
        this.handle_block_suggest_accept(item);
    }

    if (this.assets_port) {
      events.on_image_suggest_query = (query: string) => {
        this.handle_image_suggest_query(generation, query);
      };
    }

    if (this.tag_port) {
      events.on_tag_suggest_query = (query: string) => {
        this.handle_tag_suggest_query(generation, query);
      };
      events.on_tag_suggest_accept = (tag: string) => {
        this.callbacks.on_tag_accepted?.(tag);
      };
    }

    if (this.tag_port || this.notes_port) {
      events.on_dsl_query_suggest = (query: string) => {
        this.handle_dsl_suggest_query(generation, "query", query);
      };
      events.on_dsl_query_dismiss = () => {
        this.session?.set_dsl_suggestions?.("query", [], 0);
      };
      events.on_dsl_base_suggest = (query: string) => {
        this.handle_dsl_suggest_query(generation, "base", query);
      };
      events.on_dsl_base_dismiss = () => {
        this.session?.set_dsl_suggestions?.("base", [], 0);
      };
      events.on_dsl_tasks_suggest = (query: string) => {
        this.handle_dsl_suggest_query(generation, "tasks", query);
      };
      events.on_dsl_tasks_dismiss = () => {
        this.session?.set_dsl_suggestions?.("tasks", [], 0);
      };
    }

    if (this.reference_store) {
      events.on_cite_suggest_query = (query: string) => {
        this.handle_cite_suggest_query(query);
      };
      events.on_cite_accept = (citekey: string) => {
        this.handle_cite_accept(citekey);
      };
    }

    if (this.search_service || this.tag_port || this.reference_store) {
      events.on_at_palette_note_query = (
        query: string,
        markdown_only: boolean,
      ) => {
        this.handle_at_palette_note_query(generation, query, markdown_only);
      };
      events.on_at_palette_heading_query = (heading_query: string) => {
        this.handle_at_palette_heading_query(generation, heading_query);
      };
      events.on_at_palette_tag_query = (query: string) => {
        this.handle_at_palette_tag_query(generation, query);
      };
      events.on_at_palette_cite_query = (query: string) => {
        this.handle_at_palette_cite_query(query);
      };
      events.on_at_palette_command_execute = (command_id: string) => {
        this.callbacks.on_command_execute?.(command_id);
      };
    }

    if (this.search_service) {
      const { search_service } = this;
      events.get_available_command_ids = () =>
        new Set(
          search_service
            .search_commands("")
            .flatMap((item) =>
              item.kind === "command" ? item.command.id : [],
            ),
        );
    }

    if (this.notes_store) {
      events.on_at_palette_recents_query = (query: string) => {
        this.handle_at_palette_recents_query(query);
      };
    }

    if (this.outline_store) {
      const outline_store = this.outline_store;
      events.on_outline_change = (headings) => {
        if (!this.is_generation_current(generation)) return;
        const note_path = this.get_active_note_path();
        outline_store.set_headings(headings, note_path ?? undefined);

        this.show_pending_place();
      };
      events.on_active_heading_change = (id) => {
        if (!this.is_generation_current(generation)) return;
        outline_store.set_active_from_cursor(id);
      };
    }

    if (this.callbacks.on_markdown_lsp_hover) {
      const hover_cb = this.callbacks.on_markdown_lsp_hover;
      events.on_markdown_lsp_hover = (line: number, character: number) => {
        const note = this.active_note;
        if (
          !note ||
          !this.is_generation_current(generation) ||
          is_draft_note_path(note.meta.path)
        ) {
          return Promise.resolve(null);
        }
        return hover_cb(note.meta.path, line, character);
      };
    }

    if (this.callbacks.on_markdown_lsp_hover_result) {
      events.on_markdown_lsp_hover_result =
        this.callbacks.on_markdown_lsp_hover_result;
    }

    if (this.callbacks.on_markdown_lsp_definition) {
      const def_cb = this.callbacks.on_markdown_lsp_definition;
      events.on_markdown_lsp_definition = (line: number, character: number) => {
        const note = this.active_note;
        if (
          !note ||
          !this.is_generation_current(generation) ||
          is_draft_note_path(note.meta.path)
        ) {
          return Promise.resolve([]);
        }
        return def_cb(note.meta.path, line, character);
      };
    }

    if (this.callbacks.on_markdown_lsp_definition_navigate) {
      events.on_markdown_lsp_definition_navigate =
        this.callbacks.on_markdown_lsp_definition_navigate;
    }

    if (this.callbacks.on_lsp_link_navigate) {
      events.on_lsp_link_navigate = this.callbacks.on_lsp_link_navigate;
    }
    if (this.callbacks.on_lsp_link_open_url) {
      events.on_lsp_link_open_url = this.callbacks.on_lsp_link_open_url;
    }

    if (this.callbacks.on_markdown_lsp_completion) {
      const completion_cb = this.callbacks.on_markdown_lsp_completion;
      events.on_markdown_lsp_completion = (line: number, character: number) => {
        const note = this.active_note;
        if (
          !note ||
          !this.is_generation_current(generation) ||
          is_draft_note_path(note.meta.path)
        ) {
          return Promise.resolve([]);
        }
        return completion_cb(note.meta.path, line, character);
      };
    }

    if (this.callbacks.get_markdown_lsp_completion_trigger_characters) {
      events.get_markdown_lsp_completion_trigger_characters =
        this.callbacks.get_markdown_lsp_completion_trigger_characters;
    }

    if (this.callbacks.on_markdown_lsp_inlay_hints) {
      const hints_cb = this.callbacks.on_markdown_lsp_inlay_hints;
      events.on_markdown_lsp_inlay_hints = () => {
        const note = this.active_note;
        if (
          !note ||
          !this.is_generation_current(generation) ||
          is_draft_note_path(note.meta.path)
        ) {
          return Promise.resolve([]);
        }
        return hints_cb(note.meta.path);
      };
    }

    if (this.callbacks.on_markdown_lsp_code_actions) {
      const code_actions_cb = this.callbacks.on_markdown_lsp_code_actions;
      events.on_markdown_lsp_code_actions = (
        start_line,
        start_character,
        end_line,
        end_character,
      ) => {
        const note = this.active_note;
        if (
          !note ||
          !this.is_generation_current(generation) ||
          is_draft_note_path(note.meta.path)
        ) {
          return Promise.resolve([]);
        }
        return code_actions_cb(
          note.meta.path,
          start_line,
          start_character,
          end_line,
          end_character,
        );
      };
    }

    if (this.callbacks.on_markdown_lsp_code_action_resolve) {
      events.on_markdown_lsp_code_action_resolve =
        this.callbacks.on_markdown_lsp_code_action_resolve;
    }

    if (this.callbacks.on_lsp_code_actions) {
      const lsp_code_actions_cb = this.callbacks.on_lsp_code_actions;
      events.on_lsp_code_actions = (
        start_line,
        start_character,
        end_line,
        end_character,
      ) => {
        const note = this.active_note;
        if (
          !note ||
          !this.is_generation_current(generation) ||
          is_draft_note_path(note.meta.path)
        ) {
          return Promise.resolve([]);
        }
        return lsp_code_actions_cb(
          note.meta.path,
          start_line,
          start_character,
          end_line,
          end_character,
        );
      };
    }

    if (this.callbacks.on_lsp_code_action_resolve) {
      events.on_lsp_code_action_resolve =
        this.callbacks.on_lsp_code_action_resolve;
    }

    return events;
  }

  // Session transitions must never interleave: the lazy editor port awaits
  // before creating the view, so overlapping recreates can attach a stale
  // view (and toolbar) to the current root. Serialize all transitions;
  // generation checks remain as a second line of defense.
  private enqueue_transition(run: () => void | Promise<void>): Promise<void> {
    this.transition_depth++;
    let next: Promise<void>;
    if (this.transition_depth === 1) {
      try {
        next = Promise.resolve(run());
      } catch (error) {
        next = Promise.reject(
          error instanceof Error ? error : new Error(String(error)),
        );
      }
    } else {
      next = this.transition.then(run);
    }
    this.transition = next
      .then(
        () => undefined,
        () => undefined,
      )
      .then(() => {
        this.transition_depth--;
      });
    return next;
  }

  private recreate_session(): Promise<void> {
    return this.enqueue_transition(() => this.perform_recreate_session());
  }

  private async perform_recreate_session(): Promise<void> {
    const host_root = this.host_root;
    const active_note = this.active_note;
    if (!host_root || !active_note) return;

    const generation = this.next_session_generation();

    this.teardown_session();
    if (typeof host_root.replaceChildren === "function") {
      host_root.replaceChildren();
    }

    const next_session = await this.editor_port.start_session({
      root: host_root,
      initial_markdown: active_note.markdown,
      note_path: active_note.meta.path,
      vault_id: this.vault_store.vault?.id ?? null,
      events: this.create_session_events(generation),
      syntax_reveal_enabled: this.syntax_reveal_enabled,
      native_link_hover_enabled: this.native_link_hover_enabled,
      native_wiki_suggest_enabled: this.native_wiki_suggest_enabled,
      native_link_click_enabled: this.native_link_click_enabled,
      source_surface: {
        flush_pending: () => {
          this.flush_pending_source_edit();
        },
        catch_up: () => {
          this.catch_up_visual_with_source();
        },
      },
    });

    if (!this.is_generation_current(generation)) {
      this.destroy_session_instance(next_session);
      return;
    }

    this.session = next_session;
    if (this.toolbar_visibility) {
      next_session.set_toolbar_visibility?.(this.toolbar_visibility);
    }
    this.show_pending_place();
  }

  private teardown_session() {
    const current = this.session;
    if (!current) return;
    this.session = null;
    this.destroy_session_instance(current);
  }

  private destroy_session_instance(session: EditorSession) {
    try {
      session.destroy();
    } catch (error) {
      log.error("Editor teardown failed", { error });
      session.get_view?.()?.dom.remove();
    }
  }
}
