import type { Plugin } from "prosemirror-state";
import type { EditorView } from "prosemirror-view";
import type { PluginContext, EditorExtension } from "./types";
import { create_core_extension } from "./core_extension";
import { create_math_extension } from "./math_extension";
import { create_code_block_extension } from "./code_block_extension";
import { create_image_extension } from "./image_extension";
import {
  create_table_enter_plugin,
  create_table_extension,
} from "./table_extension";
import { create_task_list_extension } from "./task_list_extension";
import { create_details_extension } from "./details_extension";
import { create_callout_extension } from "./callout_extension";
import { create_callout_enter_plugin } from "../adapters/callout_keymap_plugin";
import { create_heading_extension } from "./heading_extension";
import { create_marks_extension } from "./marks_extension";
import { create_link_extension } from "./link_extension";
import { create_find_extension } from "./find_extension";
import { create_wiki_link_extension } from "./wiki_link_extension";
import { create_suggest_extension } from "./suggest_extension";
import { create_code_fence_language_prose_plugin } from "../adapters/code_fence_language_plugin";
import type { SlashCommandConfig } from "../adapters/slash_command_plugin";
import { create_embed_extension } from "./embed_extension";
import { create_paste_extension } from "./paste_extension";
import { create_lsp_extension } from "./lsp_extension";
import { create_toolbar_extension } from "./toolbar_extension";
import type { ToolbarConfig } from "./toolbar_extension";
import { create_image_context_menu_extension } from "./image_context_menu_extension";
import { create_block_drag_handle_extension } from "./block_drag_handle_extension";
import { create_diagnostics_decoration_plugin } from "../adapters/diagnostics_decoration_plugin";
import { create_ambient_anchor_plugin } from "../adapters/ambient_anchor_plugin";
import { create_block_selection_plugin } from "../adapters/block_selection_plugin";
import { create_placeholder_plugin } from "../adapters/placeholder_plugin";
import { create_ai_inline_extension } from "./ai_inline_extension";
import type { AiMenuPluginConfig } from "../adapters/ai_menu_plugin";
import { create_frontmatter_extension } from "./frontmatter_extension";
import { create_tag_pill_extension } from "./tag_pill_extension";
import { create_mark_syntax_reveal_plugin } from "../adapters/mark_syntax_reveal_plugin";
import { create_source_in_place_plugin } from "../adapters/source_in_place_plugin";
import { create_block_id_decoration_plugin } from "../adapters/block_id_decoration_plugin";
import { create_footnote_plugin } from "../adapters/footnote_plugin";
import { create_comment_decoration_plugin } from "../adapters/comment_decoration_plugin";

export type AssembledExtensions = {
  plugins: Plugin[];
  on_note_path_change: (path: string) => void;
  edit_link: (view: EditorView) => boolean;
};

export function assemble_extensions(
  ctx: PluginContext,
  toolbar_config: ToolbarConfig,
  slash_config?: SlashCommandConfig,
  ai_inline_config?: AiMenuPluginConfig,
): AssembledExtensions {
  const toolbar = create_toolbar_extension(
    toolbar_config,
    ctx.events.on_image_paste_requested,
    ctx.events.get_hotkey_label,
  );
  const extensions: EditorExtension[] = [
    // Must precede core_extension so its Backspace handling runs before
    // undoInputRule/baseKeymap.
    ...(ctx.syntax_reveal_enabled
      ? [
          {
            plugins: [
              create_source_in_place_plugin(),
              create_mark_syntax_reveal_plugin(),
            ],
          },
        ]
      : []),
    { plugins: [create_block_id_decoration_plugin()] },
    create_heading_extension(),
    // Must also precede core_extension: handleKeyDown stops at the first
    // handler that returns true, and baseKeymap's Enter (newlineInCode,
    // createParagraphNear) returns true in every block. Registered after core,
    // none of these menus could ever accept a suggestion.
    { plugins: [create_code_fence_language_prose_plugin()] },
    create_suggest_extension(ctx, slash_config),
    create_wiki_link_extension(ctx),
    // Precedes core_extension because baseKeymap's Enter splits the cell
    // paragraph, and follows the menus so Enter still accepts a suggestion.
    { plugins: [create_table_enter_plugin()] },
    { plugins: [create_callout_enter_plugin()] },
    create_core_extension(ctx),
    create_frontmatter_extension(ctx),
    create_code_block_extension({
      smart_blocks: ctx.smart_blocks,
      get_note_path: ctx.get_note_path,
      inline_html_trust: ctx.inline_html_trust,
    }),
    create_math_extension(),
    create_details_extension(),
    create_callout_extension(),
    create_table_extension(),
    create_image_extension(ctx),
    create_marks_extension(),
    create_link_extension(ctx),
    create_task_list_extension(),
    create_find_extension(),
    create_embed_extension(ctx),
    create_paste_extension(ctx),
    create_lsp_extension(ctx),
    toolbar,
    create_image_context_menu_extension(ctx.events.on_image_menu_action),
    create_block_drag_handle_extension({
      on_image_payload: ctx.events.on_image_paste_requested,
    }),
    create_ai_inline_extension(ai_inline_config),
    create_tag_pill_extension(ctx.tag_pill_menu),
    { plugins: [create_footnote_plugin()] },
    { plugins: [create_comment_decoration_plugin()] },
    { plugins: [create_block_selection_plugin()] },
    { plugins: [create_diagnostics_decoration_plugin(ctx.get_markdown)] },
    { plugins: [create_ambient_anchor_plugin()] },
    { plugins: [create_placeholder_plugin()] },
  ];

  const plugins: Plugin[] = [];
  const note_path_callbacks: Array<(path: string) => void> = [];

  for (const ext of extensions) {
    plugins.push(...ext.plugins);
    if (ext.on_note_path_change) {
      note_path_callbacks.push(ext.on_note_path_change);
    }
  }

  return {
    plugins,
    edit_link: toolbar.edit_link,
    on_note_path_change(path: string) {
      for (const cb of note_path_callbacks) cb(path);
    },
  };
}

export type { PluginContext, EditorExtension } from "./types";
export type { ResolveAssetUrlForVault, ResolveVaultFilePath } from "./types";
export {
  editor_context_plugin_key,
  outline_plugin_key,
  dirty_state_plugin_key,
} from "./core_extension";
export {
  toggle_heading_fold,
  collapse_all_headings,
  expand_all_headings,
  restore_heading_folds,
} from "./heading_extension";
export { find_highlight_plugin_key } from "./find_extension";
export {
  wiki_link_plugin_key,
  set_wiki_suggestions,
  set_heading_suggestions,
  set_block_suggestions,
  type WikiQueryEvent,
} from "./wiki_link_extension";
export {
  set_tag_suggestions,
  set_cite_suggestions,
  set_image_suggestions,
  set_at_palette_suggestions,
} from "./suggest_extension";
export type { CiteSuggestionItem } from "./suggest_extension";
export {
  excalidraw_embed_plugin_key,
  file_embed_plugin_key,
  note_embed_plugin_key,
} from "./embed_extension";
export type { ToolbarConfig } from "./toolbar_extension";
export {
  block_selection_plugin_key,
  get_block_selection,
  clear_block_selection,
} from "../adapters/block_selection_plugin";
export {
  ai_menu_plugin_key,
  get_ai_menu_state,
  dispatch_ai_menu,
  type AiMenuState,
  type AiMenuMode,
  type AiMenuMeta,
  type AiMenuPluginConfig,
} from "../adapters/ai_menu_plugin";
