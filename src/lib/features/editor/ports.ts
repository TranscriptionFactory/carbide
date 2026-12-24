import type { VaultId } from "$lib/shared/types/ids";
import type {
  CursorInfo,
  PastedImagePayload,
  EditorSelectionSnapshot,
} from "$lib/shared/types/editor";
import type { OutlineHeading } from "$lib/features/outline";
import type { CiteSuggestionItem } from "$lib/features/editor/adapters/cite_suggest_plugin";
import type { TagItem } from "$lib/features/editor/adapters/tag_suggest_plugin";
import type { DslLanguage } from "$lib/features/editor/adapters/dsl_suggest_plugin";
import type { DslSuggestion } from "$lib/shared/types/dsl_suggestion";
import type {
  AtPaletteCategory,
  AtPaletteItem,
} from "$lib/features/editor/adapters/at_palette_types";
import type { ToolbarVisibility } from "$lib/shared/types/editor_settings";
import type { Diagnostic } from "$lib/features/diagnostics";
import type { AmbientNotice } from "$lib/features/assistant";
import type {
  FindMatchesListener,
  FindOptions,
  FindSelection,
} from "$lib/features/editor/domain/find_types";
import type { RichClipboardPayload } from "$lib/features/clipboard";
import type { BlockPlacement } from "$lib/features/editor/adapters/block_transforms";

export type FindReplaceResult = {
  match_count: number;
  selected_index: number;
};

export type WikiQueryEvent =
  | { kind: "note"; query: string }
  | { kind: "heading"; note_name: string | null; heading_query: string }
  | { kind: "block"; note_name: string | null; block_query: string };

export type BufferConfig = {
  note_path: string;
  vault_id: VaultId | null;
  initial_markdown: string;
  is_dirty?: boolean;
  restore_policy: BufferRestorePolicy;
  restore_cursor_offset?: number;
};

export type BufferRestorePolicy = "reuse_cache" | "fresh";
export type InternalLinkSource = "markdown" | "wiki";

export type BlockSuggestion = {
  block_id: string | null;
  text: string;
  end_line: number;
  end_offset: number;
  note_path: string;
};

export type EditorSession = {
  destroy: () => void;
  set_markdown: (markdown: string, options?: { undoable?: boolean }) => void;
  apply_markdown_diff?: (new_markdown: string) => boolean;
  replace_doc_undoable?: (markdown: string) => void;
  get_markdown: () => string;
  insert_text_at_cursor: (text: string) => void;
  replace_selection?: (text: string) => void;
  get_selected_text?: () => string | null;
  mark_clean: (saved_content?: string) => void;
  is_dirty: () => boolean;
  focus: () => void;
  scroll_cursor_into_view?: () => void;
  refresh_session_links?: () => void;
  set_wiki_suggestions?: (
    items: Array<{
      title: string;
      path: string;
      kind: "existing" | "planned";
      ref_count?: number | undefined;
    }>,
  ) => void;
  set_heading_suggestions?: (
    items: Array<{ text: string; level: number }>,
  ) => void;
  set_block_suggestions?: (items: BlockSuggestion[]) => void;
  set_image_suggestions?: (
    items: Array<{ path: string; name: string }>,
  ) => void;
  set_tag_suggestions?: (items: TagItem[]) => void;
  set_dsl_suggestions?: (
    language: DslLanguage,
    items: DslSuggestion[],
    from_offset: number,
  ) => void;
  set_cite_suggestions?: (items: CiteSuggestionItem[]) => void;
  set_at_palette_suggestions?: (
    category: AtPaletteCategory,
    items: AtPaletteItem[],
  ) => void;
  open_buffer: (config: BufferConfig) => void;
  rename_buffer: (old_note_path: string, new_note_path: string) => void;
  close_buffer: (note_path: string) => void;
  get_selection_range?: () => FindSelection | null;
  update_find_state?: (
    query: string,
    selected_index: number,
    options: FindOptions,
    on_matches_change?: FindMatchesListener,
  ) => number;
  replace_at_match?: (
    match_index: number,
    replacement: string,
  ) => FindReplaceResult;
  replace_all_matches?: (replacement: string) => FindReplaceResult;
  scroll_to_position?: (pos: number) => void;
  heading_position?: (heading_id: string) => number | null;
  find_block_anchor_position?: (block_id: string) => number | null;
  get_cursor_markdown_offset?: () => number;
  set_cursor_from_markdown_offset?: (offset: number) => void;
  get_cursor_block_anchor?: () => import("$lib/features/editor/adapters/cursor_offset_mapper").BlockAnchor;
  set_cursor_from_block_anchor?: (
    anchor: import("$lib/features/editor/adapters/cursor_offset_mapper").BlockAnchor,
  ) => void;
  set_editable?: (editable: boolean) => void;
  set_spellcheck?: (enabled: boolean) => void;
  toggle_heading_fold?: (pos?: number) => void;
  collapse_all_heading_folds?: () => void;
  expand_all_heading_folds?: () => void;
  update_task_checkbox?: (
    line_number: number,
    status: "todo" | "doing" | "done",
  ) => boolean;
  set_toolbar_visibility?: (mode: ToolbarVisibility) => void;
  trigger_hover_at_cursor?: () => void;
  update_diagnostics?: (diagnostics: Diagnostic[]) => void;
  update_ambient_anchors?: (notices: AmbientNotice[]) => void;
  get_view?: () => import("prosemirror-view").EditorView | null;
  turn_into?: (target: string, attrs?: Record<string, unknown>) => void;
  turn_into_at?: (
    target: string,
    attrs: Record<string, unknown> | undefined,
    pos: number,
  ) => void;
  unwrap_callout?: () => void;
  duplicate_block?: () => void;
  edit_link?: () => boolean;
  delete_block?: () => void;
  duplicate_block_at?: (pos: number) => void;
  delete_block_at?: (pos: number) => void;
  block_pos_at_coords?: (
    x: number,
    y: number,
    target?: Element | null,
  ) => number | null;
  insert_block_at?: (pos: number | null, placement: BlockPlacement) => void;
  ensure_block_id_at?: (pos: number | null) => string | null;
  block_supports_id_at?: (pos: number) => boolean;
  batch_turn_into?: (
    target: string,
    attrs: Record<string, unknown> | undefined,
    positions: Set<number>,
  ) => void;
  copy_blocks_payload?: (positions: Set<number>) => RichClipboardPayload | null;
  selection_at_coords?: (x: number, y: number) => boolean;
  copy_selection_payload?: () => RichClipboardPayload | null;
  delete_selection?: () => void;
  paste_payload?: (
    payload: RichClipboardPayload,
    at?: { x: number; y: number },
  ) => void;
  batch_duplicate?: (positions: Set<number>) => void;
  batch_delete?: (positions: Set<number>) => void;
  get_block_selection?: () => Set<number>;
  clear_block_selection?: () => void;
  is_document_shared?: () => boolean;
  flush_shared_document?: () => void;
};

export type EditorEventHandlers = {
  get_hotkey_label?: (action_id: string) => string | null;
  resolve_session_link?: (
    target: string,
  ) => { id: string; title: string } | null;
  on_markdown_change: (markdown: string) => void;
  on_dirty_state_change: (is_dirty: boolean) => void;
  /**
   * The live document moved ahead of (or caught up with) the serialized
   * markdown snapshot at the moment serialization completes.
   */
  on_doc_ahead_of_snapshot_change?: (ahead: boolean) => void;
  on_cursor_change?: (info: CursorInfo) => void;
  on_selection_change?: (selection: EditorSelectionSnapshot | null) => void;
  // `line`, when given, is a 0-based markdown line the caller wants scrolled to
  // after the note opens — the channel smart blocks open section rows through.
  on_internal_link_click?: (
    raw_path: string,
    base_note_path: string,
    source: InternalLinkSource,
    line?: number,
  ) => void;
  on_open_document?: (file_path: string, base_note_path: string) => void;
  on_external_link_click?: (url: string) => void;
  on_anchor_link_click?: ((fragment: string) => void) | undefined;
  on_image_paste_requested?: (payload: PastedImagePayload) => void;
  on_image_menu_action?: (action_id: string, src: string) => void;
  on_file_drop_requested?: (payload: PastedImagePayload) => void;
  on_wiki_suggest_query?: (event: WikiQueryEvent) => void;
  on_block_suggest_accept?: (item: BlockSuggestion) => Promise<string | null>;
  on_image_suggest_query?: (query: string) => void;
  on_tag_suggest_query?: (query: string) => void;
  on_tag_suggest_accept?: (tag: string) => void;
  on_dsl_query_suggest?: (query: string) => void;
  on_dsl_query_dismiss?: () => void;
  on_dsl_base_suggest?: (query: string) => void;
  on_dsl_base_dismiss?: () => void;
  on_dsl_tasks_suggest?: (query: string) => void;
  on_dsl_tasks_dismiss?: () => void;
  on_cite_suggest_query?: (query: string) => void;
  on_cite_accept?: (citekey: string) => void;
  on_at_palette_note_query?: (query: string, markdown_only: boolean) => void;
  on_at_palette_recents_query?: (query: string) => void;
  on_at_palette_heading_query?: (heading_query: string) => void;
  on_at_palette_tag_query?: (query: string) => void;
  on_at_palette_cite_query?: (query: string) => void;
  on_at_palette_command_execute?: (command_id: string) => void;
  get_available_command_ids?: () => ReadonlySet<string>;
  on_outline_change?: (headings: OutlineHeading[]) => void;
  on_active_heading_change?: (id: string | null) => void;
  on_markdown_lsp_hover?: (
    line: number,
    character: number,
  ) => Promise<{ contents: string | null } | null>;
  on_markdown_lsp_hover_result?: (
    result: { contents: string; line: number; character: number } | null,
  ) => void;
  on_markdown_lsp_definition?: (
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
  on_markdown_lsp_inlay_hints?: () => Promise<
    Array<{
      position_line: number;
      position_character: number;
      label: string;
    }>
  >;
  on_markdown_lsp_code_actions?: (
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

// The source editor that may own the live text while this session's
// ProseMirror doc trails it (source mode, in-pane split).
export type SourceSurfaceSync = {
  flush_pending: () => void;
  catch_up: () => void;
};

export type EditorSessionConfig = {
  root: HTMLElement;
  initial_markdown: string;
  note_path: string;
  vault_id: VaultId | null;
  events: EditorEventHandlers;
  spellcheck?: boolean;
  syntax_reveal_enabled: boolean;
  native_link_hover_enabled?: boolean;
  native_wiki_suggest_enabled?: boolean;
  native_link_click_enabled?: boolean;
  source_surface?: SourceSurfaceSync;
};

export interface EditorPort {
  start_session: (config: EditorSessionConfig) => Promise<EditorSession>;
}
