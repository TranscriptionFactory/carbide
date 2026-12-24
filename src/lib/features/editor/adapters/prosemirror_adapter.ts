import {
  EditorState,
  Plugin,
  PluginKey,
  TextSelection,
  type Transaction,
} from "prosemirror-state";
import { closeHistory, redoDepth, undoDepth } from "prosemirror-history";
import { ReplaceStep } from "prosemirror-transform";
import { EditorView } from "prosemirror-view";
import { Slice, Fragment } from "prosemirror-model";
import type { Node as ProseNode } from "prosemirror-model";
import {
  parse_markdown,
  serialize_markdown,
  schema,
} from "./markdown_pipeline";
import type {
  BlockSuggestion,
  BufferConfig,
  EditorPort,
} from "$lib/features/editor/ports";
import type { RichClipboardPayload } from "$lib/features/clipboard";
import { create_paste_event } from "./paste_event";
import type { VaultId } from "$lib/shared/types/ids";
import type { InlineHtmlTrustConfig } from "$lib/features/editor/domain/inline_html_mode";
import {
  block_supports_id,
  ensure_block_id_at as ensure_block_id_at_cmd,
} from "$lib/features/editor/domain/block_id";
import { compute_doc_diff_replacement } from "$lib/features/editor/domain/doc_diff";
import {
  prose_cursor_to_md_offset,
  md_offset_to_prose_pos,
  prose_cursor_to_block_anchor,
  block_anchor_to_prose_pos,
  type BlockAnchor,
} from "$lib/features/editor/adapters/cursor_offset_mapper";
import { count_words } from "$lib/shared/utils/count_words";
import { create_logger } from "$lib/shared/utils/logger";
import { init_highlighter } from "./shiki_highlighter";
import type {
  CursorInfo,
  EditorSelectionSnapshot,
} from "$lib/shared/types/editor";

import { active_heading_at } from "./outline_plugin";
import { find_block_anchor_position } from "./block_anchor";
import { IdleTaskScheduler } from "$lib/features/editor/domain/idle_task_scheduler";
import {
  assemble_extensions,
  editor_context_plugin_key,
  outline_plugin_key,
  dirty_state_plugin_key,
  find_highlight_plugin_key,
  wiki_link_plugin_key,
  excalidraw_embed_plugin_key,
  file_embed_plugin_key,
  note_embed_plugin_key,
  set_wiki_suggestions,
  set_heading_suggestions,
  set_block_suggestions,
  set_image_suggestions,
  set_tag_suggestions,
  set_cite_suggestions,
  set_at_palette_suggestions,
  toggle_heading_fold,
  collapse_all_headings,
  expand_all_headings,
} from "$lib/features/editor/extensions";
import {
  set_dsl_suggestions,
  type DslLanguage,
} from "$lib/features/editor/adapters/dsl_suggest_plugin";
import type { DslSuggestion } from "$lib/shared/types/dsl_suggestion";
import { find_literal_matches_in_doc } from "$lib/features/editor/domain/find_literal_matcher";
import {
  next_active_index_after_replacement,
  normalize_active_index,
} from "$lib/features/editor/domain/find_active_index";
import { map_find_options } from "$lib/features/editor/domain/find_scope";
import type {
  FindMatchesListener,
  FindOptions,
  FindSelection,
} from "$lib/features/editor/domain/find_types";
import type { FindReplaceResult } from "$lib/features/editor/ports";
import {
  create_turn_into_command,
  duplicate_block as duplicate_block_cmd,
  duplicate_block_at as duplicate_block_at_cmd,
  delete_block as delete_block_cmd,
  delete_block_at as delete_block_at_cmd,
  batch_turn_into as batch_turn_into_cmd,
  batch_duplicate as batch_duplicate_cmd,
  batch_delete as batch_delete_cmd,
  turn_into_at as turn_into_at_cmd,
  unwrap_callout as unwrap_callout_cmd,
} from "$lib/features/editor/adapters/block_transforms";
import type {
  BlockPlacement,
  TurnIntoTarget,
} from "$lib/features/editor/adapters/block_transforms";
import {
  get_block_selection,
  clear_block_selection,
} from "$lib/features/editor/adapters/block_selection_plugin";
import {
  resolve_top_level_block,
  insert_paragraph_at,
} from "$lib/features/editor/adapters/block_drag_handle_plugin";
import { block_pos_at_coords as block_pos_at_coords_impl } from "$lib/features/editor/adapters/block_pos_at_coords";
import { SKIP_FRONTMATTER_GUARD } from "$lib/features/editor/adapters/frontmatter_guard_plugin";
import {
  build_copy_blocks_payload,
  build_copy_selection_payload,
} from "$lib/features/editor/adapters/copy_blocks_payload";
import { create_editor_dom_parser } from "$lib/features/editor/adapters/editor_dom_parser";
import type {
  ResolveAssetUrlForVault,
  ResolveVaultFilePath,
  CiteSuggestionItem,
} from "$lib/features/editor/extensions";
import type { ToolbarConfig } from "$lib/features/editor/extensions/toolbar_extension";
import type { SlashCommandConfig } from "$lib/features/editor/adapters/slash_command_plugin";
import type { AiMenuPluginConfig } from "$lib/features/editor/adapters/ai_menu_plugin";
import type { FrontmatterWidgetConfig } from "$lib/features/editor/adapters/frontmatter_view_plugin";
import type { TagPillMenuConfig } from "$lib/features/editor/adapters/tag_pill_plugin";
import {
  create_smart_block_registry,
  create_tasks_smart_block_handler,
  create_query_smart_block_handler,
  create_backlinks_smart_block_handler,
  create_base_smart_block_handler,
} from "$lib/features/smart_blocks";
import type {
  TaskQueryCallbacks,
  SmartBlockContext,
  QueryResult,
  NoteLinksSnapshot,
  BaseQueryOutcome,
} from "$lib/features/smart_blocks";
import type { TaskPort } from "$lib/features/task";
import type { ToolbarVisibility } from "$lib/shared/types/editor_settings";
import { trigger_lsp_hover } from "./lsp_hover_plugin";
import type { Diagnostic } from "$lib/features/diagnostics";
import { update_prosemirror_diagnostics } from "./diagnostics_decoration_plugin";
import type { AmbientNotice } from "$lib/features/assistant";
import { update_prosemirror_ambient_anchors } from "./ambient_anchor_plugin";
import { normalize_source_in_place } from "./source_in_place_plugin";
import { PRESENTATION_ONLY_META } from "$lib/features/editor/domain/presentation_only_meta";
import { mark_remote_replay } from "$lib/features/editor/domain/remote_replay_meta";
import {
  create_note_document_hub,
  type NoteDocumentMember,
  type NoteDocumentSnapshot,
} from "./note_document_hub";

const log = create_logger("prosemirror_adapter");

init_highlighter();

const LARGE_DOC_LINE_THRESHOLD = 8000;
const LARGE_DOC_CHAR_THRESHOLD = 400_000;

function count_lines(text: string): number {
  if (text === "") return 1;
  let lines = 1;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) lines++;
  }
  return lines;
}

function is_large_markdown(text: string): boolean {
  if (text.length >= LARGE_DOC_CHAR_THRESHOLD) return true;
  return count_lines(text) >= LARGE_DOC_LINE_THRESHOLD;
}

function count_newlines(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    if (text.charCodeAt(i) === 10) n++;
  }
  return n;
}

function doc_text(doc: ProseNode): string {
  return doc.textBetween(0, doc.content.size, "\n");
}

function count_doc_words(doc: ProseNode): number {
  return count_words(doc_text(doc).replaceAll("\n", " "));
}

function count_doc_lines(doc: ProseNode): number {
  return count_newlines(doc_text(doc)) + 1;
}

function line_from_pos(doc: ProseNode, pos: number): number {
  return count_newlines(doc.textBetween(0, pos, "\n")) + 1;
}

const STATUS_TO_CHECKED: Record<"todo" | "doing" | "done", boolean | null> = {
  todo: false,
  doing: null,
  done: true,
};

function calculate_cursor_info(
  view: EditorView,
  totals: Pick<CursorInfo, "total_lines" | "total_words"> | null,
): CursorInfo {
  const { doc, selection } = view.state;
  const $from = selection?.$from;
  const line = $from ? line_from_pos(doc, $from.pos) : 1;
  const column = $from ? $from.parentOffset + 1 : 1;
  const total_lines = totals ? totals.total_lines : count_doc_lines(doc);
  const total_words = totals ? totals.total_words : count_doc_words(doc);
  return { line, column, total_lines, total_words };
}

const cursor_plugin_key = new PluginKey("cursor-tracker");

function create_cursor_plugin(
  on_cursor_change: (info: CursorInfo) => void,
  on_selection_change?: (selection: EditorSelectionSnapshot | null) => void,
  on_active_heading_change?: (id: string | null) => void,
): Plugin {
  return new Plugin({
    key: cursor_plugin_key,
    view: () => {
      let cached: CursorInfo = {
        line: 1,
        column: 1,
        total_lines: 1,
        total_words: 0,
      };
      let prev_doc: ProseNode | null = null;
      let prev_selection: EditorState["selection"] | null = null;
      let prev_active_heading: string | null = null;
      let latest_view: EditorView | null = null;
      let totals_stale = false;
      const cursor_scheduler = new IdleTaskScheduler();

      return {
        update: (view) => {
          latest_view = view;
          const doc_changed = view.state.doc !== prev_doc;
          const selection_changed =
            doc_changed || view.state.selection !== prev_selection;
          if (doc_changed) totals_stale = true;
          prev_doc = view.state.doc;
          prev_selection = view.state.selection;

          const $from = view.state.selection?.$from;
          // The line number needs a document walk, so it is recomputed with
          // the deferred totals; the status bar may lag one frame behind.
          cached = {
            ...cached,
            column: $from ? $from.parentOffset + 1 : 1,
          };

          if (selection_changed) {
            cursor_scheduler.schedule(() => {
              if (!latest_view) return;
              cached = calculate_cursor_info(
                latest_view,
                totals_stale ? null : cached,
              );
              totals_stale = false;
              on_cursor_change(cached);
            });
          }

          on_cursor_change(cached);

          if (selection_changed && on_selection_change) {
            const { from, to } = view.state.selection;
            if (from === to) {
              on_selection_change(null);
            } else {
              on_selection_change({
                text: view.state.doc.textBetween(from, to, "\n", "\n"),
                start: null,
                end: null,
              });
            }
          }

          if (selection_changed && on_active_heading_change) {
            const headings =
              outline_plugin_key.getState(view.state)?.headings ?? [];
            const active = active_heading_at(
              headings,
              view.state.selection.from,
            );
            if (active !== prev_active_heading) {
              prev_active_heading = active;
              on_active_heading_change(active);
            }
          }
        },
        destroy() {
          cursor_scheduler.dispose();
          latest_view = null;
        },
      };
    },
  });
}

const markdown_change_plugin_key = new PluginKey<object>("markdown-change");

// The plugin state is a fresh token per content change; transactions that
// only reshape the document's presentation keep the token, so the session
// skips their (byte-identical) re-serialization and dirty flip.
function create_markdown_change_plugin(
  on_change: (doc: ProseNode) => void,
): Plugin<object> {
  return new Plugin<object>({
    key: markdown_change_plugin_key,
    state: {
      init: () => ({}),
      apply: (tr, token) =>
        tr.docChanged && tr.getMeta(PRESENTATION_ONLY_META) !== true
          ? {}
          : token,
    },
    view: (view) => {
      let prev_doc: ProseNode | null = null;
      let prev_token = markdown_change_plugin_key.getState(view.state);
      return {
        update: (view) => {
          if (view.state.doc === prev_doc) return;
          prev_doc = view.state.doc;
          const token = markdown_change_plugin_key.getState(view.state);
          if (token === prev_token) return;
          prev_token = token;
          on_change(view.state.doc);
        },
      };
    },
  });
}

function build_task_query_callbacks(
  port: TaskPort,
  get_vault_id: () => VaultId | null,
  open_note?: (path: string) => void,
): TaskQueryCallbacks {
  return {
    async query_tasks(query) {
      const vid = get_vault_id();
      if (!vid) return [];
      return port.queryTasks(vid, query);
    },
    async toggle_task(task) {
      const vid = get_vault_id();
      if (!vid) return;
      await port.updateTaskState(vid, {
        path: task.path,
        line_number: task.line_number,
        status: task.status,
      });
    },
    ...(open_note && { open_note }),
  };
}

function build_smart_blocks_config(deps: {
  task_port: TaskPort;
  run_query: (text: string) => Promise<QueryResult>;
  get_links: (
    vault_id: VaultId,
    note_path: string,
  ) => Promise<NoteLinksSnapshot>;
  run_base_query: (
    vault_id: VaultId,
    query: string,
  ) => Promise<BaseQueryOutcome>;
  get_note_path: () => string;
  get_vault_id: () => VaultId | null;
  open_note: SmartBlockContext["open_note"] | undefined;
  subscribe_to_changes: SmartBlockContext["subscribe_to_changes"];
}) {
  const registry = create_smart_block_registry();
  registry.register(
    create_tasks_smart_block_handler(
      build_task_query_callbacks(
        deps.task_port,
        deps.get_vault_id,
        deps.open_note,
      ),
    ),
  );
  registry.register(
    create_query_smart_block_handler({ run_query: deps.run_query }),
  );
  registry.register(
    create_backlinks_smart_block_handler({ get_links: deps.get_links }),
  );
  registry.register(
    create_base_smart_block_handler({ run_base_query: deps.run_base_query }),
  );

  return {
    registry,
    make_context: (): SmartBlockContext => ({
      note_path: deps.get_note_path(),
      vault_id: deps.get_vault_id(),
      open_note: deps.open_note ?? (() => {}),
      subscribe_to_changes: deps.subscribe_to_changes,
    }),
  };
}

const PARTIAL_UNWRAP_CONTAINERS = new Set(["callout", "details_block"]);

// A partial selection inside a callout/collapsible is cut from the document
// root, so the container node travels with it and the serializer would re-emit
// `> [!note]` / `<details>` markup the user never selected. A whole-node copy
// arrives with both boundaries closed and keeps its markup.
function normalize_clipboard_fragment(slice: Slice): Fragment {
  if (slice.openStart === 0 && slice.openEnd === 0) return slice.content;
  const last_index = slice.content.childCount - 1;
  const nodes: ProseNode[] = [];
  slice.content.forEach((node, _offset, index) => {
    const cut_open =
      (index === 0 && slice.openStart > 0) ||
      (index === last_index && slice.openEnd > 0);
    if (cut_open && PARTIAL_UNWRAP_CONTAINERS.has(node.type.name)) {
      node.forEach((section) => nodes.push(section));
    } else {
      nodes.push(node);
    }
  });
  return Fragment.from(nodes);
}

export function serialize_clipboard_text(slice: Slice): string {
  let all_code = true;
  slice.content.forEach((node) => {
    if (node.type.name !== "code_block") all_code = false;
  });
  if (all_code && slice.content.childCount > 0) {
    const parts: string[] = [];
    slice.content.forEach((node) => {
      parts.push(node.textContent);
    });
    return parts.join("\n");
  }
  const wrap = schema.topNodeType.create(
    null,
    normalize_clipboard_fragment(slice),
  );
  const md = serialize_markdown(wrap);
  return md.replace(/&#x([0-9A-Fa-f]+);/g, (_match, hex) =>
    String.fromCharCode(parseInt(hex, 16)),
  );
}

function is_empty_paragraph(node: ProseNode | null): boolean {
  return node?.type === schema.nodes.paragraph && node.content.size === 0;
}

// The live doc ends with an empty paragraph that Markdown does not hold.
function with_trailing_paragraph_of(
  live: ProseNode,
  parsed: ProseNode,
): ProseNode {
  if (!is_empty_paragraph(live.lastChild)) return parsed;
  if (is_empty_paragraph(parsed.lastChild)) return parsed;
  return parsed.copy(parsed.content.addToEnd(schema.nodes.paragraph.create()));
}

// Transform.replace fits the slice to its place and can split a node, so the
// exact step is used, and only when it gives the target.
function replace_changed_range(
  tr: Transaction,
  target: ProseNode,
): Transaction {
  const change = compute_doc_diff_replacement(tr.doc, target);
  if (!change) return tr;
  const step = new ReplaceStep(change.from, change.to, change.slice);
  return step.apply(tr.doc).doc?.eq(target)
    ? tr.step(step)
    : tr.replaceWith(0, tr.doc.content.size, target.content);
}

// No document serializes to a NUL, so text with this baseline stays unsaved
// until the next save.
const UNKNOWN_SAVED_MARKDOWN = "\0";

export function create_prosemirror_editor_port(args?: {
  resolve_asset_url_for_vault?: ResolveAssetUrlForVault;
  resolve_vault_file_path?: ResolveVaultFilePath;
  load_svg_preview?: (vault_id: string, path: string) => Promise<string | null>;
  slash_config?: SlashCommandConfig;
  ai_inline_config?: AiMenuPluginConfig;
  frontmatter_widget?: FrontmatterWidgetConfig;
  tag_pill_menu?: TagPillMenuConfig;
  task_port?: TaskPort;
  inline_html_trust?: InlineHtmlTrustConfig | undefined;
  run_query?: (text: string) => Promise<QueryResult>;
  get_links?: (
    vault_id: VaultId,
    note_path: string,
  ) => Promise<NoteLinksSnapshot>;
  run_base_query?: (
    vault_id: VaultId,
    query: string,
  ) => Promise<BaseQueryOutcome>;
  subscribe_to_changes?: SmartBlockContext["subscribe_to_changes"];
  note_embed?: {
    read_note: (vault_id: string, note_path: string) => Promise<string | null>;
    subscribe_to_changes: (
      handler: (event: import("$lib/features/watcher").VaultFsEvent) => void,
    ) => () => void;
  };
}): EditorPort {
  const resolve_asset_url_for_vault = args?.resolve_asset_url_for_vault ?? null;
  const resolve_vault_file_path = args?.resolve_vault_file_path;
  const load_svg_preview_fn = args?.load_svg_preview ?? undefined;
  const slash_config = args?.slash_config;
  const ai_inline_config = args?.ai_inline_config;
  const frontmatter_widget = args?.frontmatter_widget;
  const tag_pill_menu = args?.tag_pill_menu;
  const task_port = args?.task_port;
  const inline_html_trust = args?.inline_html_trust;
  const run_query = args?.run_query;
  const get_links = args?.get_links;
  const run_base_query = args?.run_base_query;
  const subscribe_to_changes = args?.subscribe_to_changes;
  const note_embed_args = args?.note_embed;
  const document_hub = create_note_document_hub();

  return {
    start_session: (config) => {
      const { root, initial_markdown, note_path, vault_id, events } = config;
      const {
        on_markdown_change,
        on_dirty_state_change,
        on_cursor_change,
        on_selection_change,
        on_outline_change,
        on_active_heading_change,
        on_doc_ahead_of_snapshot_change,
      } = events;

      let current_markdown = initial_markdown;
      let saved_markdown = current_markdown;
      let current_is_dirty = false;
      let suppress_change_echo = false;
      let view: EditorView | null = null;
      const outline_scheduler = new IdleTaskScheduler();
      let emitted_outline_revision: number | null = null;
      const serialize_scheduler = new IdleTaskScheduler();
      let pending_doc: ProseNode | null = null;
      // The document that the text of the source pane stands for. The serializer
      // can write it differently: Markdown keeps no space at the end of a line.
      let source_match: { doc: ProseNode; markdown: string } | null = null;
      let doc_at_save: ProseNode | null = null;
      let is_large_note = is_large_markdown(current_markdown);
      let current_note_path = note_path;
      let current_vault_id = vault_id;

      type BufferEntry = {
        state: EditorState;
        note_path: string;
        markdown: string;
        saved_markdown: string;
        is_dirty: boolean;
      };

      const buffer_map = new Map<string, BufferEntry>();

      // Serialization is O(document), so doc changes only schedule it; the
      // debounced idle run (or a forced flush on read) does the real work.
      function run_serialize() {
        const doc = pending_doc;
        pending_doc = null;
        if (!doc) return;
        const new_md = serialize_as_published(doc);
        // Serialization ran, with or without a change: the snapshot is no
        // longer behind the live document either way.
        on_doc_ahead_of_snapshot_change?.(false);
        if (new_md === current_markdown) {
          reconcile_dirty();
          return;
        }
        current_markdown = new_md;
        is_large_note = is_large_markdown(new_md);
        reconcile_dirty();
        on_markdown_change(new_md);
      }

      function serialize_as_published(doc: ProseNode): string {
        const match =
          source_match?.markdown === current_markdown ? source_match : null;
        if (match?.doc === doc) return current_markdown;
        const markdown = serialize_markdown(doc);
        if (!match || markdown === current_markdown) return markdown;
        return markdown === serialize_markdown(match.doc)
          ? current_markdown
          : markdown;
      }

      function reconcile_dirty() {
        const now_dirty = current_markdown !== saved_markdown;
        if (now_dirty !== current_is_dirty) {
          current_is_dirty = now_dirty;
          on_dirty_state_change(now_dirty);
        }
      }

      // Single choke point for readers that need the markdown to match the
      // live doc: a pending doc change is serialized before returning.
      function get_current_markdown(): string {
        if (pending_doc !== null) serialize_scheduler.flush();
        return current_markdown;
      }

      function cancel_pending_serialize() {
        pending_doc = null;
        serialize_scheduler.cancel();
      }

      // --- Assemble plugins via extensions ---

      const toolbar_config: ToolbarConfig = {
        toolbar_visibility: "always_hide",
      };

      const assembled = assemble_extensions(
        {
          events,
          get_note_path: () => current_note_path,
          get_vault_id: () => current_vault_id,
          get_markdown: get_current_markdown,
          resolve_asset_url_for_vault,
          resolve_vault_file_path,
          load_svg_preview: load_svg_preview_fn,
          frontmatter_widget,
          tag_pill_menu,
          inline_html_trust,
          syntax_reveal_enabled: config.syntax_reveal_enabled,
          native_link_hover_enabled: config.native_link_hover_enabled ?? true,
          native_wiki_suggest_enabled:
            config.native_wiki_suggest_enabled ?? true,
          native_link_click_enabled: config.native_link_click_enabled ?? true,
          ...(task_port && {
            smart_blocks: build_smart_blocks_config({
              task_port,
              run_query:
                run_query ??
                (() =>
                  Promise.resolve({
                    items: [],
                    total: 0,
                    elapsed_ms: 0,
                    query_text: "",
                  })),
              get_links:
                get_links ??
                (() =>
                  Promise.resolve({
                    backlinks: [],
                    outlinks: [],
                    orphan_links: [],
                    attachments: [],
                  })),
              run_base_query:
                run_base_query ??
                (() => Promise.resolve({ rows: [], available_properties: [] })),
              get_note_path: () => current_note_path,
              get_vault_id: () => current_vault_id,
              open_note: events.on_internal_link_click
                ? (path: string, fragment?: string, line?: number) => {
                    events.on_internal_link_click?.(
                      fragment ? `${path}#${fragment}` : path,
                      current_note_path,
                      "wiki",
                      line,
                    );
                  }
                : undefined,
              subscribe_to_changes: subscribe_to_changes ?? (() => () => {}),
            }),
          }),
          ...(note_embed_args && {
            note_embed: {
              read_note: async (note_path: string) => {
                const vid = current_vault_id;
                if (!vid) return "";
                const doc = await note_embed_args.read_note(vid, note_path);
                return doc;
              },
              parse_markdown,
              subscribe_to_changes: note_embed_args.subscribe_to_changes,
            },
          }),
        },
        toolbar_config,
        slash_config,
        ai_inline_config,
      );

      // --- Build base plugins ---

      const base_plugins: Plugin[] = [...assembled.plugins];

      // Session-specific plugins (tightly coupled to session state)
      base_plugins.push(
        create_markdown_change_plugin((doc) => {
          if (suppress_change_echo) return;
          pending_doc = doc;
          on_doc_ahead_of_snapshot_change?.(true);
          // Optimistic flip: the string compare happens at serialize time,
          // but autosave scheduling and the tab dot must not lag a keystroke.
          // reconcile_dirty clears a wrong flip (e.g. undo back to saved).
          if (!current_is_dirty && doc !== doc_at_save) {
            current_is_dirty = true;
            on_dirty_state_change(true);
          }
          serialize_scheduler.schedule(run_serialize);

          if (on_outline_change) {
            outline_scheduler.schedule(emit_outline_if_restructured);
          }
        }),
      );

      if (on_cursor_change) {
        base_plugins.push(
          create_cursor_plugin(
            on_cursor_change,
            on_selection_change,
            on_active_heading_change,
          ),
        );
      }

      base_plugins.push(
        new Plugin({
          props: {
            handleDOMEvents: {
              focus: () => {
                config.source_surface?.flush_pending();
                flush_shared_document();
                return false;
              },
            },
          },
        }),
      );

      const document_member: NoteDocumentMember = {
        get_state: () => require_view().state,
        get_snapshot: () => ({
          doc: require_view().state.doc,
          markdown: get_current_markdown(),
          saved_markdown,
          is_dirty: current_is_dirty,
        }),
        apply_remote: apply_remote_transaction,
        resync: resync_from_live_doc,
        adopt_baseline: adopt_shared_baseline,
        flush_pending: () => {
          config.source_surface?.flush_pending();
          if (pending_doc !== null) serialize_scheduler.flush();
        },
        catch_up: () => config.source_surface?.catch_up(),
      };

      function require_view(): EditorView {
        if (!view) throw new Error(`${current_note_path}: editor view is gone`);
        return view;
      }

      function apply_remote_transaction(tr: Transaction): boolean {
        if (!view) return true;
        const result = view.state.applyTransaction(tr);
        view.updateState(result.state);
        const [root, ...appended] = result.transactions;
        return root === tr && appended.every((t) => !t.docChanged);
      }

      function resync_from_live_doc(doc: ProseNode) {
        if (!view) return;
        const tr = replace_changed_range(view.state.tr, doc);
        if (!tr.docChanged) return;
        view.updateState(view.state.apply(mark_remote_replay(tr)));
      }

      function take_markdown_of_same_doc(markdown: string, doc: ProseNode) {
        // A source edit that is still pending makes this document different.
        config.source_surface?.flush_pending();
        if (!view?.state.doc.eq(doc)) return;
        if (pending_doc === null && current_markdown === markdown) return;
        cancel_pending_serialize();
        current_markdown = markdown;
        is_large_note = is_large_markdown(markdown);
        on_markdown_change(markdown);
      }

      function adopt_shared_baseline(saved: string, saved_doc?: ProseNode) {
        if (!view) return;
        saved_markdown = saved;
        if (saved_doc) take_markdown_of_same_doc(saved, saved_doc);
        get_current_markdown();
        reconcile_dirty();
        if (!current_is_dirty) dispatch_mark_clean(view);
      }

      function share_doc_changes(transactions: readonly Transaction[]) {
        const [first] = transactions;
        if (!first || !transactions.some((t) => t.docChanged)) return;
        if (!document_hub.has_peers(current_note_path, document_member)) return;
        document_hub.broadcast_steps(current_note_path, document_member, {
          steps: transactions.flatMap((t) => t.steps),
          before_size: first.before.content.size,
        });
      }

      function flush_shared_document() {
        if (!document_hub.has_peers(current_note_path, document_member)) return;
        document_hub.flush_pending(current_note_path);
      }

      // A cached state for a note that stays open elsewhere goes stale with
      // the next remote edit; returning to the note adopts the live doc.
      function evict_stale_cache_entry() {
        if (document_hub.has_peers(current_note_path, document_member)) {
          buffer_map.delete(current_note_path);
        }
      }

      // A same-path reload rebuilds the state detached, so its rebuild
      // dispatches never reach peers holding the old doc; peers then take
      // the reloaded doc whole.
      function push_reload_to_peers(v: EditorView) {
        document_hub.resync_peers(
          current_note_path,
          document_member,
          v.state.doc,
        );
        document_hub.broadcast_baseline(
          current_note_path,
          document_member,
          saved_markdown,
        );
      }

      function adopt_live_snapshot(live: NoteDocumentSnapshot) {
        current_markdown = live.markdown;
        saved_markdown = live.saved_markdown;
        current_is_dirty = live.is_dirty;
        is_large_note = is_large_markdown(current_markdown);
      }

      // --- Create editor state ---

      const live_at_start = document_hub.live_snapshot(note_path);
      if (live_at_start) adopt_live_snapshot(live_at_start);

      let parsed_doc: ProseNode;
      try {
        parsed_doc = live_at_start?.doc ?? parse_markdown(current_markdown);
      } catch {
        parsed_doc =
          schema.topNodeType.createAndFill() ??
          schema.node("doc", null, schema.node("paragraph"));
      }

      const state = EditorState.create({
        schema,
        doc: parsed_doc,
        plugins: base_plugins,
      });
      // Seed before the first update fires the change plugin (init meta
      // transactions reuse this doc), or every open would flip dirty.
      doc_at_save = state.doc;

      let is_editable = true;

      let spellcheck_enabled = config.spellcheck ?? true;
      // Browser spellcheck re-checks the whole editable on large notes, so it
      // is off above the large-doc threshold regardless of the setting. The
      // view re-reads this on every update, so threshold crossings apply on
      // the next transaction.
      const spellcheck_attributes = () => ({
        spellcheck: String(spellcheck_enabled && !is_large_note),
      });

      view = new EditorView(root, {
        state,
        editable: () => is_editable,
        attributes: spellcheck_attributes,
        dispatchTransaction: (tr) => {
          if (!view) return;
          try {
            const { state: new_state, transactions } =
              view.state.applyTransaction(tr);
            view.updateState(new_state);
            share_doc_changes(transactions);
          } catch (error: unknown) {
            log.error("Transaction dispatch failed", { error });
          }
        },
        domParser: create_editor_dom_parser(state.schema),
        clipboardTextSerializer: serialize_clipboard_text,
      });

      // --- Session helpers ---

      function run_view_action(fn: (v: EditorView) => void) {
        if (!view) return;
        try {
          fn(view);
        } catch (error: unknown) {
          log.error("Editor action failed", { error });
        }
      }

      function emit_outline_headings() {
        if (!on_outline_change || !view) return;
        const plugin_state = outline_plugin_key.getState(view.state);
        if (plugin_state) {
          emitted_outline_revision = plugin_state.structure_revision;
          on_outline_change(plugin_state.headings);
        }
      }

      function emit_outline_if_restructured() {
        if (!view) return;
        const revision = outline_plugin_key.getState(
          view.state,
        )?.structure_revision;
        if (revision !== emitted_outline_revision) emit_outline_headings();
      }

      function get_buffer_entry_from_view_state(
        state: EditorState,
      ): BufferEntry {
        return {
          state,
          note_path: current_note_path,
          markdown: current_markdown,
          saved_markdown,
          is_dirty: current_is_dirty,
        };
      }

      function sync_runtime_dirty_from_buffer(entry: BufferEntry) {
        current_is_dirty = entry.is_dirty;
        saved_markdown = entry.saved_markdown;
      }

      function save_current_buffer() {
        if (!current_note_path || !view) return;
        get_current_markdown();
        buffer_map.set(
          current_note_path,
          get_buffer_entry_from_view_state(view.state),
        );
      }

      // An undo step of the old document, mapped onto a replaced one, can put
      // old text back. Reconfiguring twice starts only the history again: a
      // plugin that stays keeps its state.
      function clear_undo_history(v: EditorView) {
        const { state } = v;
        const { plugins } = state;
        const kept = plugins.filter((plugin) => {
          const alone = state.reconfigure({ plugins: [plugin] });
          return !(undoDepth(alone) > 0 || redoDepth(alone) > 0);
        });
        if (kept.length === plugins.length) return;
        v.updateState(
          state.reconfigure({ plugins: kept }).reconfigure({ plugins }),
        );
      }

      function dispatch_editor_context_update(v: EditorView) {
        const context_tr = v.state.tr.setMeta(editor_context_plugin_key, {
          action: "update",
          note_path: current_note_path,
        });
        v.dispatch(context_tr);
      }

      function dispatch_full_scan(v: EditorView) {
        const embed_scan_tr = v.state.tr
          .setMeta(excalidraw_embed_plugin_key, { action: "full_scan" })
          .setMeta(file_embed_plugin_key, { action: "full_scan" })
          .setMeta(note_embed_plugin_key, { action: "full_scan" });
        v.dispatch(embed_scan_tr);

        const full_scan_tr = v.state.tr.setMeta(wiki_link_plugin_key, {
          action: "full_scan",
        });
        v.dispatch(full_scan_tr);
      }

      function dispatch_mark_clean(v: EditorView) {
        const clean_tr = v.state.tr.setMeta(dirty_state_plugin_key, {
          action: "mark_clean",
        });
        v.dispatch(clean_tr);
        saved_markdown = current_markdown;
        current_is_dirty = false;
        doc_at_save = v.state.doc;
      }

      if (!is_large_note) {
        run_view_action((v) => {
          suppress_change_echo = true;
          try {
            dispatch_full_scan(v);
          } finally {
            suppress_change_echo = false;
          }
          cancel_pending_serialize();
        });
      }

      if (live_at_start) {
        doc_at_save = current_is_dirty ? null : view.state.doc;
        on_markdown_change(current_markdown);
        if (current_is_dirty) on_dirty_state_change(true);
      } else {
        saved_markdown = current_markdown;
        current_is_dirty = false;
        doc_at_save = view.state.doc;
      }
      document_hub.attach(current_note_path, document_member);

      save_current_buffer();
      emit_outline_headings();

      function mark_clean(saved_content?: string) {
        run_view_action((v) => {
          const tr = v.state.tr;
          tr.setMeta(dirty_state_plugin_key, { action: "mark_clean" });
          v.dispatch(tr);
        });
        if (saved_content !== undefined) {
          saved_markdown = saved_content;
        } else {
          saved_markdown = get_current_markdown();
        }
        doc_at_save = view?.state.doc ?? null;
        if (current_is_dirty) {
          current_is_dirty = false;
          on_dirty_state_change(false);
        }
        const holds_saved_text = get_current_markdown() === saved_markdown;
        document_hub.broadcast_baseline(
          current_note_path,
          document_member,
          saved_markdown,
          holds_saved_text ? view?.state.doc : undefined,
        );
      }

      // --- Session handle ---

      const handle = {
        destroy() {
          if (!view) return;
          if (pending_doc !== null) serialize_scheduler.flush();
          document_hub.detach(current_note_path, document_member);
          const dying_view = view;
          view = null;
          serialize_scheduler.dispose();
          outline_scheduler.dispose();
          buffer_map.clear();
          // A throw in plugin-view destroy must not leave the dead editor
          // DOM (and its toolbar host) attached to the root.
          try {
            dying_view.destroy();
          } finally {
            dying_view.dom.remove();
          }
        },
        set_markdown(markdown: string, options?: { undoable?: boolean }) {
          if (!view) return;
          if (pending_doc === null && markdown === current_markdown) return;
          is_large_note = is_large_markdown(markdown);
          current_markdown = markdown;

          let new_doc: ProseNode;
          try {
            new_doc = parse_markdown(markdown);
          } catch {
            return;
          }

          const { doc } = view.state;
          const target = with_trailing_paragraph_of(doc, new_doc);
          if (options?.undoable && !target.eq(doc)) {
            const tr = replace_changed_range(view.state.tr, target);
            tr.setMeta(SKIP_FRONTMATTER_GUARD, true);
            suppress_change_echo = true;
            try {
              view.dispatch(closeHistory(tr));
              view.dispatch(closeHistory(view.state.tr));
            } finally {
              suppress_change_echo = false;
            }
          } else if (!target.eq(doc)) {
            suppress_change_echo = true;
            try {
              const tr = view.state.tr.replaceWith(
                0,
                view.state.doc.content.size,
                new_doc.content,
              );
              tr.setMeta("addToHistory", false);
              view.dispatch(tr);
            } finally {
              suppress_change_echo = false;
            }
            clear_undo_history(view);
          }
          cancel_pending_serialize();

          const now_dirty = current_markdown !== saved_markdown;
          if (now_dirty !== current_is_dirty) {
            current_is_dirty = now_dirty;
            on_dirty_state_change(now_dirty);
          }

          // Converge a non-canonical input the way the inline serialize used
          // to: doc and cache must agree before the next edit diffs them.
          pending_doc = view.state.doc;
          run_serialize();

          if (!is_large_note) {
            run_view_action((v) => {
              dispatch_full_scan(v);
            });
          }
          save_current_buffer();
        },
        apply_markdown_diff(new_markdown: string): boolean {
          if (!view) return false;
          // A caller with the text from before a pending edit brings nothing
          // new: the edit is published and stays in the document.
          const published_markdown = current_markdown;
          const live_markdown = get_current_markdown();
          if (new_markdown === published_markdown) return false;
          if (new_markdown === live_markdown) return false;

          let new_doc: ProseNode;
          try {
            new_doc = parse_markdown(new_markdown);
          } catch {
            return false;
          }

          const tr = replace_changed_range(
            view.state.tr,
            with_trailing_paragraph_of(view.state.doc, new_doc),
          );
          tr.setMeta("addToHistory", false);
          suppress_change_echo = true;
          try {
            view.dispatch(tr);
          } finally {
            suppress_change_echo = false;
          }

          // The suppressed dispatch left any pending serialize pointing at
          // the pre-diff doc; it must not overwrite the replacement later.
          cancel_pending_serialize();
          is_large_note = is_large_markdown(new_markdown);
          current_markdown = new_markdown;

          if (!is_large_note) {
            run_view_action((v) => {
              dispatch_full_scan(v);
            });
          }
          source_match = { doc: view.state.doc, markdown: new_markdown };
          save_current_buffer();
          return true;
        },
        replace_doc_undoable(markdown: string) {
          if (!view) return;
          let new_doc: ProseNode;
          try {
            new_doc = parse_markdown(markdown);
          } catch {
            return;
          }

          const tr = replace_changed_range(
            view.state.tr,
            with_trailing_paragraph_of(view.state.doc, new_doc),
          );
          if (tr.docChanged) {
            tr.setMeta(SKIP_FRONTMATTER_GUARD, true);
            // Typing just before a save stays a step of its own.
            closeHistory(tr);
            suppress_change_echo = true;
            try {
              view.dispatch(tr);
            } finally {
              suppress_change_echo = false;
            }
          }

          cancel_pending_serialize();
          is_large_note = is_large_markdown(markdown);
          current_markdown = markdown;

          if (!is_large_note) {
            run_view_action((v) => {
              dispatch_full_scan(v);
            });
          }
          source_match = { doc: view.state.doc, markdown };
          save_current_buffer();
        },
        get_markdown() {
          return get_current_markdown();
        },
        insert_text_at_cursor(text: string) {
          run_view_action((v) => {
            const { state: s } = v;
            try {
              const doc = parse_markdown(text);
              const tr = s.tr.replaceSelection(new Slice(doc.content, 0, 0));
              v.dispatch(tr);
              v.focus();
            } catch {
              const tr = s.tr.insertText(
                text,
                s.selection.from,
                s.selection.to,
              );
              v.dispatch(tr.scrollIntoView());
              v.focus();
            }
          });
        },
        replace_selection(text: string) {
          run_view_action((v) => {
            const { state: s } = v;
            try {
              const doc = parse_markdown(text);
              const tr = s.tr.replaceSelection(new Slice(doc.content, 0, 0));
              v.dispatch(tr);
              v.focus();
            } catch {
              const tr = s.tr.insertText(
                text,
                s.selection.from,
                s.selection.to,
              );
              v.dispatch(tr.scrollIntoView());
              v.focus();
            }
          });
        },
        get_selected_text() {
          if (!view) return null;
          const { from, to } = view.state.selection;
          if (from === to) return null;
          return view.state.doc.textBetween(from, to, "\n", "\n");
        },
        mark_clean,
        is_dirty() {
          return current_is_dirty;
        },
        open_buffer(next_config: BufferConfig) {
          if (!view) return;

          const restore_policy = next_config.restore_policy;
          const should_reuse_cache = restore_policy === "reuse_cache";
          const is_same_path = next_config.note_path === current_note_path;
          if (!is_same_path || should_reuse_cache) {
            save_current_buffer();
          }
          const baseline = is_same_path
            ? saved_markdown
            : buffer_map.get(next_config.note_path)?.saved_markdown;
          if (!is_same_path) evict_stale_cache_entry();
          document_hub.detach(current_note_path, document_member);
          const live = is_same_path
            ? null
            : document_hub.live_snapshot(next_config.note_path);

          // Everything below is programmatic and the tail emits the
          // authoritative markdown + dirty state itself. The updateState
          // calls recreate plugin views, whose first update fires the change
          // plugin against a doc that did not really change — without the
          // echo guard that would flip dirty optimistically and corrupt the
          // restored state.
          const v = view;
          suppress_change_echo = true;
          try {
            current_vault_id = next_config.vault_id;
            current_note_path = next_config.note_path;
            assembled.on_note_path_change(current_note_path);

            const previous_selection =
              is_same_path && restore_policy === "fresh"
                ? v.state.selection
                : null;

            const raw_saved_entry =
              should_reuse_cache && !live
                ? buffer_map.get(next_config.note_path)
                : null;
            const saved_entry =
              raw_saved_entry &&
              raw_saved_entry.markdown === next_config.initial_markdown
                ? raw_saved_entry
                : null;
            if (live) {
              v.updateState(
                EditorState.create({
                  schema: v.state.schema,
                  doc: live.doc,
                  plugins: base_plugins,
                }),
              );
              adopt_live_snapshot(live);
            } else if (saved_entry) {
              v.updateState(saved_entry.state);
              current_markdown = saved_entry.markdown;
              sync_runtime_dirty_from_buffer(saved_entry);
              is_large_note = is_large_markdown(current_markdown);
            } else {
              let new_parsed_doc: ProseNode;
              try {
                new_parsed_doc = parse_markdown(next_config.initial_markdown);
              } catch {
                new_parsed_doc =
                  v.state.schema.topNodeType.createAndFill() ?? v.state.doc;
              }

              let selection: TextSelection | undefined;
              if (previous_selection) {
                try {
                  const max_pos = new_parsed_doc.content.size;
                  const anchor = Math.min(previous_selection.anchor, max_pos);
                  const head = Math.min(previous_selection.head, max_pos);
                  selection = TextSelection.create(
                    new_parsed_doc,
                    anchor,
                    head,
                  );
                } catch {
                  // positions invalid for new doc
                }
              } else if (next_config.restore_cursor_offset !== undefined) {
                try {
                  const pos = md_offset_to_prose_pos(
                    new_parsed_doc,
                    next_config.restore_cursor_offset,
                    next_config.initial_markdown,
                  );
                  const clamped = Math.min(pos, new_parsed_doc.content.size);
                  selection = TextSelection.create(new_parsed_doc, clamped);
                } catch {
                  // offset invalid for new doc
                }
              }

              const state_config: Parameters<typeof EditorState.create>[0] = {
                schema: v.state.schema,
                doc: new_parsed_doc,
                plugins: base_plugins,
              };
              if (selection) {
                state_config.selection = selection;
              }
              const new_state = EditorState.create(state_config);

              v.updateState(new_state);
              current_markdown = next_config.initial_markdown;
              is_large_note = is_large_markdown(current_markdown);
            }

            dispatch_editor_context_update(v);

            if (live) {
              if (!is_large_note) dispatch_full_scan(v);
            } else if (
              (restore_policy === "fresh" || !saved_entry) &&
              !is_large_note
            ) {
              dispatch_full_scan(v);
              dispatch_mark_clean(v);
            } else if (!saved_entry) {
              saved_markdown = current_markdown;
              current_is_dirty = false;
            }

            if (next_config.is_dirty && !live) {
              saved_markdown = baseline ?? UNKNOWN_SAVED_MARKDOWN;
              current_is_dirty = true;
            }
          } finally {
            suppress_change_echo = false;
          }

          // A pending serialize from before the switch points at the old
          // doc; current_markdown was just set explicitly, so drop it.
          cancel_pending_serialize();
          doc_at_save = current_is_dirty ? null : v.state.doc;

          buffer_map.set(
            current_note_path,
            get_buffer_entry_from_view_state(v.state),
          );
          if (is_same_path) push_reload_to_peers(v);
          document_hub.attach(current_note_path, document_member);

          on_markdown_change(current_markdown);
          on_dirty_state_change(current_is_dirty);
          emit_outline_headings();
        },
        rename_buffer(old_note_path: string, new_note_path: string) {
          if (old_note_path === new_note_path) return;

          const entry = buffer_map.get(old_note_path);
          buffer_map.delete(old_note_path);
          if (entry) {
            buffer_map.set(new_note_path, {
              ...entry,
              note_path: new_note_path,
            });
          }

          if (current_note_path !== old_note_path) return;
          document_hub.rename(old_note_path, new_note_path, document_member);
          current_note_path = new_note_path;
          assembled.on_note_path_change(current_note_path);

          run_view_action((v) => {
            dispatch_editor_context_update(v);
            buffer_map.set(
              current_note_path,
              get_buffer_entry_from_view_state(v.state),
            );
          });
        },
        is_document_shared() {
          return document_hub.has_peers(current_note_path, document_member);
        },
        flush_shared_document,
        close_buffer(note_path_to_close: string) {
          buffer_map.delete(note_path_to_close);
          if (current_note_path === note_path_to_close) {
            document_hub.detach(current_note_path, document_member);
            current_note_path = "";
          }
        },
        focus() {
          view?.focus();
        },

        scroll_cursor_into_view() {
          if (!view) return;
          view.dispatch(view.state.tr.scrollIntoView());
        },
        refresh_session_links() {
          if (!view) return;
          view.dispatch(
            view.state.tr.setMeta(wiki_link_plugin_key, {
              action: "refresh_sessions",
            }),
          );
        },
        set_wiki_suggestions(
          items: Array<{
            title: string;
            path: string;
            kind: "existing" | "planned";
            ref_count?: number | undefined;
          }>,
        ) {
          if (!view) return;
          set_wiki_suggestions(view, items);
        },
        set_heading_suggestions(items: Array<{ text: string; level: number }>) {
          if (!view) return;
          set_heading_suggestions(view, items);
        },
        set_block_suggestions(items: BlockSuggestion[]) {
          if (!view) return;
          set_block_suggestions(view, items);
        },
        set_image_suggestions(items: Array<{ path: string; name: string }>) {
          if (!view) return;
          set_image_suggestions(view, items);
        },
        set_tag_suggestions(
          items: Array<{ tag: string; count: number; promoted: boolean }>,
        ) {
          if (!view) return;
          set_tag_suggestions(view, items);
        },
        set_dsl_suggestions(
          language: DslLanguage,
          items: DslSuggestion[],
          from_offset: number,
        ) {
          if (!view) return;
          set_dsl_suggestions(view, language, items, from_offset);
        },
        set_cite_suggestions(items: CiteSuggestionItem[]) {
          if (!view) return;
          set_cite_suggestions(view, items);
        },
        set_at_palette_suggestions(
          category: Parameters<typeof set_at_palette_suggestions>[1],
          items: Parameters<typeof set_at_palette_suggestions>[2],
        ) {
          if (!view) return;
          set_at_palette_suggestions(view, category, items);
        },
        get_selection_range(): FindSelection | null {
          let selection: FindSelection | null = null;
          run_view_action((v) => {
            const { from, to } = v.state.selection;
            if (from === to) return;
            selection = {
              from,
              to,
              text: v.state.doc.textBetween(from, to, "\n", "\n"),
            };
          });
          return selection;
        },
        update_find_state(
          query: string,
          selected_index: number,
          options: FindOptions,
          on_matches_change?: FindMatchesListener,
        ): number {
          let match_count = 0;
          run_view_action((v) => {
            const tr = v.state.tr.setMeta(find_highlight_plugin_key, {
              query,
              selected_index,
              options,
              on_matches_change,
            });
            v.dispatch(tr);

            const plugin_state = find_highlight_plugin_key.getState(v.state);
            match_count = plugin_state?.match_positions.length ?? 0;

            if (query) {
              const positions = plugin_state?.match_positions;
              const match = positions?.[selected_index];
              if (match) {
                const dom = v.domAtPos(match.from);
                const node =
                  dom.node instanceof HTMLElement
                    ? dom.node
                    : dom.node.parentElement;
                node?.scrollIntoView({ behavior: "smooth", block: "center" });
              }
            }
          });
          return match_count;
        },
        replace_at_match(
          match_index: number,
          replacement: string,
        ): FindReplaceResult {
          let result: FindReplaceResult = {
            match_count: 0,
            selected_index: 0,
          };
          run_view_action((v) => {
            const plugin_state = find_highlight_plugin_key.getState(v.state);
            if (!plugin_state?.match_positions.length) return;
            const active_index = normalize_active_index(
              match_index,
              plugin_state.match_positions.length,
            );
            const match = plugin_state.match_positions[active_index];
            if (!match) return;

            const tr = v.state.tr.insertText(replacement, match.from, match.to);
            // `next_index` has to be in the meta before dispatch, so this scan
            // cannot wait for the plugin. It reads tr.doc, so the range has to
            // be mapped to match — but the meta below must still carry the
            // UNMAPPED options, because the plugin maps them on arrival.
            const next_matches = find_literal_matches_in_doc(
              tr.doc,
              plugin_state.query,
              map_find_options(plugin_state.options, tr.mapping),
            );
            const next_index = next_active_index_after_replacement(
              next_matches,
              match.from,
              replacement.length,
            );
            tr.setMeta(find_highlight_plugin_key, {
              query: plugin_state.query,
              selected_index: next_index,
              options: plugin_state.options,
            });
            const next_match = next_matches[next_index];
            if (next_match) {
              tr.setSelection(
                TextSelection.create(tr.doc, next_match.from, next_match.to),
              );
              tr.scrollIntoView();
            }
            v.dispatch(tr);
            result = {
              match_count: next_matches.length,
              selected_index: next_index,
            };
          });
          return result;
        },
        replace_all_matches(replacement: string): FindReplaceResult {
          let result: FindReplaceResult = {
            match_count: 0,
            selected_index: 0,
          };
          run_view_action((v) => {
            const plugin_state = find_highlight_plugin_key.getState(v.state);
            if (!plugin_state?.match_positions.length) return;
            const sorted = [...plugin_state.match_positions].sort(
              (a, b) => b.from - a.from,
            );
            let tr = v.state.tr;
            for (const match of sorted) {
              tr = tr.insertText(replacement, match.from, match.to);
            }
            tr.setMeta(find_highlight_plugin_key, {
              query: plugin_state.query,
              selected_index: 0,
              options: plugin_state.options,
            });
            v.dispatch(tr);
            // Read the count the plugin just computed rather than re-scanning:
            // it has already mapped the range through this transaction.
            const next_state = find_highlight_plugin_key.getState(v.state);
            result = {
              match_count: next_state?.match_positions.length ?? 0,
              selected_index: 0,
            };
          });
          return result;
        },
        scroll_to_position(pos: number) {
          run_view_action((v) => {
            const node = v.nodeDOM(pos);
            if (node instanceof HTMLElement) {
              node.scrollIntoView({ behavior: "smooth", block: "start" });
            } else if (node instanceof Node) {
              (node as ChildNode).parentElement?.scrollIntoView({
                behavior: "smooth",
                block: "start",
              });
            }
          });
        },
        heading_position(heading_id: string) {
          if (!view) return null;
          const headings = outline_plugin_key.getState(view.state)?.headings;
          return headings?.find((h) => h.id === heading_id)?.pos ?? null;
        },
        find_block_anchor_position(block_id: string) {
          if (!view) return null;
          return find_block_anchor_position(view.state.doc, block_id);
        },
        get_cursor_markdown_offset() {
          if (!view) return 0;
          const { from } = view.state.selection;
          return prose_cursor_to_md_offset(
            view.state.doc,
            from,
            get_current_markdown(),
          );
        },
        set_cursor_from_markdown_offset(offset: number) {
          if (!view) return;
          const pos = md_offset_to_prose_pos(
            view.state.doc,
            offset,
            get_current_markdown(),
          );
          const clamped = Math.min(pos, view.state.doc.content.size);
          try {
            const selection = TextSelection.create(view.state.doc, clamped);
            view.dispatch(view.state.tr.setSelection(selection));
          } catch (error: unknown) {
            log.error("Failed to restore cursor position", { error });
          }
        },
        get_cursor_block_anchor(): BlockAnchor {
          if (!view) return { block_index: 0, offset_in_block: 0 };
          const { from } = view.state.selection;
          return prose_cursor_to_block_anchor(view.state.doc, from);
        },
        set_cursor_from_block_anchor(anchor: BlockAnchor) {
          if (!view) return;
          const pos = block_anchor_to_prose_pos(view.state.doc, anchor);
          const clamped = Math.min(pos, view.state.doc.content.size);
          try {
            const selection = TextSelection.create(view.state.doc, clamped);
            view.dispatch(view.state.tr.setSelection(selection));
          } catch (error: unknown) {
            log.error("Failed to restore cursor from block anchor", { error });
          }
        },
        set_editable(editable: boolean) {
          is_editable = editable;
          if (view) {
            view.setProps({ editable: () => is_editable });
          }
        },
        set_spellcheck(enabled: boolean) {
          spellcheck_enabled = enabled;
          view?.setProps({ attributes: spellcheck_attributes });
        },
        toggle_heading_fold(pos?: number) {
          run_view_action((v) => toggle_heading_fold(v, pos));
        },
        collapse_all_heading_folds() {
          run_view_action((v) => collapse_all_headings(v));
        },
        expand_all_heading_folds() {
          run_view_action((v) => expand_all_headings(v));
        },
        turn_into(target: string, attrs?: Record<string, unknown>) {
          const v = view;
          if (!v) return;
          normalize_source_in_place(v);
          const cmd = create_turn_into_command(target as TurnIntoTarget, attrs);
          cmd(v.state, v.dispatch);
        },
        turn_into_at(
          target: string,
          attrs: Record<string, unknown> | undefined,
          pos: number,
        ) {
          const v = view;
          if (!v) return;
          const normalization = normalize_source_in_place(v);
          turn_into_at_cmd(
            target as TurnIntoTarget,
            attrs,
            normalization?.mapping.map(pos) ?? pos,
            v.state,
            v.dispatch,
          );
        },
        unwrap_callout() {
          const v = view;
          if (!v) return;
          unwrap_callout_cmd(v.state, v.dispatch);
        },
        edit_link() {
          const v = view;
          if (!v?.editable) return false;
          normalize_source_in_place(v);
          return assembled.edit_link(v);
        },
        duplicate_block() {
          const v = view;
          if (!v) return;
          normalize_source_in_place(v);
          duplicate_block_cmd(v.state, v.dispatch);
        },
        delete_block() {
          const v = view;
          if (!v) return;
          delete_block_cmd(v.state, v.dispatch);
        },
        duplicate_block_at(pos: number) {
          const v = view;
          if (!v) return;
          const normalization = normalize_source_in_place(v);
          duplicate_block_at_cmd(
            normalization?.mapping.map(pos) ?? pos,
            v.state,
            v.dispatch,
          );
        },
        delete_block_at(pos: number) {
          const v = view;
          if (!v) return;
          delete_block_at_cmd(pos, v.state, v.dispatch);
        },
        block_pos_at_coords(x: number, y: number, target?: Element | null) {
          const v = view;
          if (!v) return null;
          return block_pos_at_coords_impl(v, x, y, target);
        },
        insert_block_at(pos: number | null, placement: BlockPlacement) {
          const v = view;
          if (!v) return;
          const block_pos =
            pos ?? resolve_top_level_block(v, v.state.selection.from)?.pos;
          if (block_pos == null) return;
          insert_paragraph_at(v, block_pos, placement);
        },
        ensure_block_id_at(pos: number | null) {
          const v = view;
          if (!v) return null;
          const block_pos =
            pos ?? resolve_top_level_block(v, v.state.selection.from)?.pos;
          if (block_pos == null) return null;
          return ensure_block_id_at_cmd(v.state, block_pos, v.dispatch);
        },
        block_supports_id_at(pos: number) {
          const v = view;
          if (!v) return false;
          return block_supports_id(v.state.doc, pos);
        },
        batch_turn_into(
          target: string,
          attrs: Record<string, unknown> | undefined,
          positions: Set<number>,
        ) {
          const v = view;
          if (!v) return;
          const normalization = normalize_source_in_place(v);
          batch_turn_into_cmd(
            target as TurnIntoTarget,
            attrs,
            new Set(
              [...positions].map(
                (pos) => normalization?.mapping.map(pos) ?? pos,
              ),
            ),
            v.state,
            v.dispatch,
          );
        },
        copy_blocks_payload(positions: Set<number>) {
          const v = view;
          if (!v) return null;
          return build_copy_blocks_payload(v, positions);
        },
        selection_at_coords(x: number, y: number) {
          const v = view;
          if (!v || v.state.selection.empty) return false;
          const pos = v.posAtCoords({ left: x, top: y })?.pos;
          return (
            pos !== undefined &&
            v.state.selection.ranges.some(
              ({ $from, $to }) => pos >= $from.pos && pos <= $to.pos,
            )
          );
        },
        copy_selection_payload() {
          const v = view;
          if (!v) return null;
          return build_copy_selection_payload(v);
        },
        delete_selection() {
          const v = view;
          if (!v?.editable) return;
          v.dispatch(v.state.tr.deleteSelection().scrollIntoView());
        },
        paste_payload(
          payload: RichClipboardPayload,
          at?: { x: number; y: number },
        ) {
          const v = view;
          if (!v?.editable) return;
          const pos = at && v.posAtCoords({ left: at.x, top: at.y })?.pos;
          if (pos !== undefined) {
            const { tr, doc } = v.state;
            v.dispatch(tr.setSelection(TextSelection.near(doc.resolve(pos))));
          }
          v.focus();
          v.dom.dispatchEvent(create_paste_event(payload));
        },
        batch_duplicate(positions: Set<number>) {
          const v = view;
          if (!v) return;
          const normalization = normalize_source_in_place(v);
          batch_duplicate_cmd(
            new Set(
              [...positions].map(
                (pos) => normalization?.mapping.map(pos) ?? pos,
              ),
            ),
            v.state,
            v.dispatch,
          );
        },
        batch_delete(positions: Set<number>) {
          const v = view;
          if (!v) return;
          batch_delete_cmd(positions, v.state, v.dispatch);
        },
        get_block_selection() {
          const v = view;
          if (!v) return new Set<number>();
          return get_block_selection(v.state);
        },
        clear_block_selection() {
          const v = view;
          if (!v) return;
          clear_block_selection(v);
        },
        update_task_checkbox(
          line_number: number,
          status: "todo" | "doing" | "done",
        ) {
          const v = view;
          if (!v) return false;
          const checked_val = STATUS_TO_CHECKED[status];
          let found = false;
          v.state.doc.descendants((node, pos) => {
            if (found) return false;
            if (node.type.name !== "list_item") return true;
            if (node.attrs["checked"] === undefined) return true;
            const node_line = line_from_pos(v.state.doc, pos) + 1;
            if (node_line !== line_number) return true;
            const tr = v.state.tr.setNodeMarkup(pos, undefined, {
              ...node.attrs,
              checked: checked_val,
            });
            v.dispatch(tr);
            found = true;
            return false;
          });
          return found;
        },
        set_toolbar_visibility(mode: ToolbarVisibility) {
          if (toolbar_config.toolbar_visibility === mode) return;
          toolbar_config.toolbar_visibility = mode;
          view?.updateState(view.state);
        },
        trigger_hover_at_cursor() {
          if (!view) return;
          const { from } = view.state.selection;
          trigger_lsp_hover(view, from);
        },
        update_diagnostics(diagnostics: Diagnostic[]) {
          if (!view) return;
          update_prosemirror_diagnostics(
            view,
            diagnostics,
            get_current_markdown,
          );
        },
        update_ambient_anchors(notices: AmbientNotice[]) {
          if (!view) return;
          update_prosemirror_ambient_anchors(view, notices);
        },
        get_view() {
          return view;
        },
      };

      return Promise.resolve(handle);
    },
  };
}
