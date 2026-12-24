<script lang="ts">
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import type { OpenNoteState } from "$lib/shared/types/editor";
  import FileTextIcon from "@lucide/svelte/icons/file-text";
  import PlusIcon from "@lucide/svelte/icons/plus";
  import { HotkeyKey } from "$lib/features/hotkey";
  import { Button } from "$lib/components/ui/button";
  import { DocumentViewer, DrawingTabView } from "$lib/features/document";
  import { SourceEditor, resolve_note_width_mode } from "$lib/features/editor";
  import { GraphTabView, SearchGraphTabView } from "$lib/features/graph";
  import { BasesPanel } from "$lib/features/bases";
  import {
    AssistantSessionTabView,
    AssistantProposalsTabView,
    AssistantNoticeRail,
    to_vault_relative_path,
  } from "$lib/features/assistant";
  import { EditorContextMenu } from "$lib/features/editor";
  import { SettingsTab } from "$lib/features/settings";
  import { as_markdown_text } from "$lib/shared/types/ids";

  const { stores, action_registry, services } = use_app_context();

  const open_note = $derived(stores.editor.open_note);
  const editor_mode = $derived(stores.editor.editor_mode);
  const split_view = $derived(stores.editor.split_view);
  const active_tab = $derived(stores.tab.active_tab);
  const is_canvas_tab = $derived.by(() => {
    const tab = active_tab;
    if (tab?.kind !== "document") return false;
    return tab.file_type === "canvas" || tab.file_type === "excalidraw";
  });
  const document_viewer_state = $derived.by(() => {
    const tab = active_tab;
    return tab?.kind === "document"
      ? stores.document.get_viewer_state(tab.id)
      : undefined;
  });
  const document_content_state = $derived.by(() => {
    const tab = active_tab;
    return tab?.kind === "document"
      ? stores.document.get_content_state(tab.id)
      : undefined;
  });

  const zoom = $derived(stores.editor.zoom);

  const width_mode = $derived(
    resolve_note_width_mode(
      open_note,
      stores.editor.width_mode_overrides,
      stores.ui.editor_settings.editor_width_mode,
    ),
  );

  const drag_handle_mode = $derived(
    stores.ui.editor_settings.editor_block_drag_handle,
  );
  const show_drag_handle = $derived(
    drag_handle_mode === "on_hover" || drag_handle_mode === "always",
  );
  const drag_handle_always = $derived(drag_handle_mode === "always");

  const EMPTY_LINKS = [
    { label: "Open Notes", action_id: ACTION_IDS.omnibar_open },
    { label: "Today's Note", action_id: ACTION_IDS.daily_notes_open_today },
  ] as const;
  const EMPTY_RECENTS_LIMIT = 5;

  const hotkey_for = (action_id: string): string | null =>
    stores.ui.hotkeys_config.bindings.find((b) => b.action_id === action_id)
      ?.key ?? null;
  const create_note_hotkey = $derived(hotkey_for(ACTION_IDS.note_create));
  const recent_notes = $derived(
    stores.notes.recent_notes.slice(0, EMPTY_RECENTS_LIMIT),
  );

  $effect(() => {
    if (!(split_view || editor_mode === "source") || !open_note) return;
    open_note.markdown;
    void action_registry.execute(ACTION_IDS.editor_sync_visual_from_store);
  });

  // Ambient notices are rendered by the rail and underlined in the prose. The
  // rail is offer-only: the visual-mode gate mirrors the wrapper below because
  // source mode is a separate implementation (CodeMirror's lint gutter).
  const ambient_rail_visible = $derived(
    !split_view && (editor_mode === "visual" || editor_mode === "read_only"),
  );

  const ambient_notices = $derived(
    ambient_rail_visible && open_note
      ? stores.assistant_notices.for_note(open_note.meta.path)
      : [],
  );

  $effect(() => {
    services.editor.update_visual_editor_ambient_anchors(ambient_notices);
  });

  function mount_editor(node: HTMLDivElement, note: OpenNoteState) {
    void action_registry.execute(ACTION_IDS.app_editor_mount, node, note);

    return {
      destroy() {
        void action_registry.execute(ACTION_IDS.app_editor_unmount);
      },
    };
  }
</script>

<div
  class="NoteEditor"
  data-width-mode={width_mode}
  style:zoom={zoom !== 1 ? zoom : undefined}
>
  {#if active_tab?.kind === "search_graph"}
    {#key active_tab.id}
      <SearchGraphTabView
        tab_id={active_tab.id}
        initial_query={active_tab.query}
      />
    {/key}
  {:else if active_tab?.kind === "graph"}
    <GraphTabView />
  {:else if is_canvas_tab && active_tab?.kind === "document" && !document_viewer_state?.source_view}
    <DrawingTabView
      tab_id={active_tab.id}
      file_path={active_tab.file_path}
      file_type={active_tab.file_type as "canvas" | "excalidraw"}
    />
  {:else if active_tab?.kind === "bases"}
    <BasesPanel />
  {:else if active_tab?.kind === "assistant_session"}
    <AssistantSessionTabView
      session={stores.assistant_sessions.get(active_tab.session_id)}
      vault={stores.vault.vault}
      is_live={stores.assistant_runs.active.some(
        (run) => run.origin.session_id === active_tab.session_id,
      )}
      on_open_path={(path) =>
        void action_registry.execute(
          ACTION_IDS.rag_open_citation,
          to_vault_relative_path(String(stores.vault.vault?.path ?? ""), path),
        )}
      on_open_url={(href) =>
        void action_registry.execute(ACTION_IDS.shell_open_url, href)}
    />
  {:else if active_tab?.kind === "assistant_proposals"}
    <AssistantProposalsTabView
      proposals={stores.assistant_proposals.reviewable}
      applied_history={stores.assistant_proposals.applied_history}
      session_summaries={stores.assistant_sessions.summaries}
      unattended_summaries={stores.assistant_unattended.summaries}
      on_accept_proposal={(id) =>
        void action_registry.execute(ACTION_IDS.assistant_accept_proposal, id)}
      on_accept_all_pending={(ids) =>
        void action_registry.execute(
          ACTION_IDS.assistant_accept_proposals,
          ids,
        )}
      on_reject_proposal={(id) =>
        void action_registry.execute(ACTION_IDS.assistant_reject_proposal, id)}
      on_toggle_hunk={(id, hunk_id, selected) =>
        void action_registry.execute(
          ACTION_IDS.assistant_set_proposal_hunk_selected,
          id,
          hunk_id,
          selected,
        )}
      on_revert_turn={(turn_id, confirmed) =>
        void action_registry.execute(
          ACTION_IDS.assistant_revert_turn,
          turn_id,
          confirmed,
        )}
      on_revert_session={(session_id, confirmed) =>
        void action_registry.execute(
          ACTION_IDS.assistant_revert_session,
          session_id,
          confirmed,
        )}
    />
  {:else if active_tab?.kind === "settings"}
    <SettingsTab />
  {:else if active_tab?.kind === "document" && document_viewer_state}
    <DocumentViewer
      viewer_state={document_viewer_state}
      content_state={document_content_state}
    />
  {:else if open_note}
    {#if split_view}
      <div class="NoteEditor__split-container">
        <div class="NoteEditor__split-pane">
          <EditorContextMenu>
            <div
              use:mount_editor={open_note}
              class="NoteEditor__content"
              class:show-line-numbers={stores.ui.editor_settings
                .source_editor_line_numbers}
              class:show-heading-markers={stores.ui.editor_settings
                .editor_heading_markers}
              class:show-block-drag-handle={show_drag_handle}
              class:block-drag-handle-always={drag_handle_always}
            ></div>
          </EditorContextMenu>
        </div>
        <div class="NoteEditor__split-handle"></div>
        <div class="NoteEditor__split-pane">
          {#key open_note.meta.id}
            <SourceEditor
              initial_markdown={open_note.markdown}
              show_line_numbers={stores.ui.editor_settings
                .source_editor_line_numbers}
              on_markdown_change={(md) =>
                stores.editor.set_markdown(
                  open_note.meta.id,
                  as_markdown_text(md),
                )}
              on_dirty_change={(dirty) =>
                stores.editor.set_dirty(open_note.meta.id, dirty)}
              on_cursor_change={(cursor) =>
                stores.editor.set_cursor(open_note.meta.id, cursor)}
              on_selection_change={(selection) =>
                stores.editor.set_selection(open_note.meta.id, selection)}
              on_outline_change={(headings) =>
                stores.outline?.set_headings(headings, open_note.meta.path)}
              on_destroy={(state) => {
                stores.editor.set_cursor_offset(state.cursor_offset);
                stores.editor.set_scroll_fraction(state.scroll_fraction);
              }}
            />
          {/key}
        </div>
      </div>
    {:else}
      <div
        class="NoteEditor__visual-row"
        class:NoteEditor__hidden={editor_mode !== "visual" &&
          editor_mode !== "read_only"}
      >
        <div class="NoteEditor__visual-wrapper">
          <EditorContextMenu>
            <div
              use:mount_editor={open_note}
              class="NoteEditor__content"
              class:NoteEditor__read-only={editor_mode === "read_only"}
              class:show-line-numbers={stores.ui.editor_settings
                .source_editor_line_numbers}
              class:show-heading-markers={stores.ui.editor_settings
                .editor_heading_markers}
              class:show-block-drag-handle={show_drag_handle}
              class:block-drag-handle-always={drag_handle_always}
            ></div>
          </EditorContextMenu>
        </div>
        {#if ambient_rail_visible}
          <AssistantNoticeRail
            notices={ambient_notices}
            on_offer={(notice) =>
              void action_registry.execute(
                ACTION_IDS.assistant_accept_notice,
                notice.id,
              )}
            on_dismiss={(id) =>
              void action_registry.execute(
                ACTION_IDS.assistant_dismiss_notice,
                id,
              )}
          />
        {/if}
      </div>
      {#if editor_mode === "source"}
        <SourceEditor
          initial_markdown={open_note.markdown}
          initial_cursor_offset={stores.editor.cursor_offset ||
            stores.editor.pending_cursor_restore?.source_cursor_offset ||
            0}
          initial_scroll_fraction={stores.editor.scroll_fraction}
          show_line_numbers={stores.ui.editor_settings
            .source_editor_line_numbers}
          on_markdown_change={(md) =>
            stores.editor.set_markdown(open_note.meta.id, as_markdown_text(md))}
          on_dirty_change={(dirty) =>
            stores.editor.set_dirty(open_note.meta.id, dirty)}
          on_cursor_change={(cursor) =>
            stores.editor.set_cursor(open_note.meta.id, cursor)}
          on_selection_change={(selection) =>
            stores.editor.set_selection(open_note.meta.id, selection)}
          on_outline_change={(headings) =>
            stores.outline?.set_headings(headings, open_note.meta.path)}
          on_destroy={(state) => {
            stores.editor.set_cursor_offset(state.cursor_offset);
            stores.editor.set_scroll_fraction(state.scroll_fraction);
          }}
        />
      {/if}
    {/if}
  {:else}
    <div class="NoteEditor__empty">
      <div class="NoteEditor__empty-content">
        <div class="NoteEditor__empty-icon">
          <FileTextIcon />
        </div>
        <p class="NoteEditor__empty-title">No note open</p>
        <p class="NoteEditor__empty-hint">
          Open a file from the sidebar, or create one here.
        </p>
        <div class="NoteEditor__empty-actions">
          <Button
            variant="default"
            size="sm"
            onclick={() => void action_registry.execute(ACTION_IDS.note_create)}
          >
            <PlusIcon />
            New Note
          </Button>
          {#if create_note_hotkey}
            <span class="NoteEditor__empty-shortcut-label">or press</span>
            <HotkeyKey hotkey={create_note_hotkey} />
          {/if}
        </div>
        <div class="NoteEditor__empty-actions">
          <Button
            variant="outline"
            size="sm"
            onclick={() =>
              void action_registry.execute(ACTION_IDS.canvas_create_board)}
            >New Board</Button
          >
          <Button
            variant="outline"
            size="sm"
            onclick={() =>
              void action_registry.execute(ACTION_IDS.canvas_create)}
            >New Drawing</Button
          >
        </div>
        <div class="w-full text-left">
          {#each EMPTY_LINKS as link (link.action_id)}
            {@const hotkey = hotkey_for(link.action_id)}
            <Button
              variant="ghost"
              size="sm"
              class="w-full justify-between"
              onclick={() => void action_registry.execute(link.action_id)}
            >
              {link.label}
              {#if hotkey}<HotkeyKey {hotkey} />{/if}
            </Button>
          {/each}
          {#if recent_notes.length > 0}
            <p class="px-3 pt-3 pb-1 text-xs text-muted-foreground">Recent</p>
            {#each recent_notes as note (note.id)}
              <Button
                variant="ghost"
                size="sm"
                class="w-full justify-start"
                title={note.path}
                data-testid="empty-recent-note"
                onclick={() =>
                  void action_registry.execute(ACTION_IDS.note_open, {
                    note_path: note.path,
                    cleanup_if_missing: true,
                  })}
              >
                <span class="truncate">{note.title}</span>
              </Button>
            {/each}
          {/if}
        </div>
      </div>
    </div>
  {/if}
</div>

<style>
  .NoteEditor {
    display: flex;
    flex-direction: column;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    /* Keep the browser from re-anchoring scroll when decorations/NodeViews
       resize near the viewport edge. */
    overflow-anchor: none;
    height: 100%;
  }

  /* Row so the margin rail is a sibling column of the prose, inside the
     editor pane rather than a workspace-level pane beside it. */
  .NoteEditor__visual-row {
    display: flex;
    flex-direction: row;
    flex: 1;
    min-height: 0;
  }

  .NoteEditor__visual-wrapper {
    display: flex;
    flex-direction: column;
    flex: 1;
    min-height: 0;
    min-width: 0;
  }

  .NoteEditor__content {
    width: 100%;
  }

  .NoteEditor__split-container {
    display: flex;
    flex-direction: row;
    flex: 1;
    min-height: 0;
    overflow: hidden;
  }

  .NoteEditor__split-pane {
    flex: 1 1 50%;
    min-width: 0;
    overflow-y: auto;
    overscroll-behavior-y: contain;
    overflow-anchor: none;
    height: 100%;
  }

  .NoteEditor__split-handle {
    width: 1px;
    flex-shrink: 0;
    background-color: var(--border);
  }

  .NoteEditor__hidden {
    display: none;
  }

  .NoteEditor__read-only {
    opacity: 0.85;
    cursor: default;
  }

  .NoteEditor__empty {
    display: flex;
    align-items: center;
    justify-content: center;
    flex: 1;
    min-height: 0;
  }

  .NoteEditor__empty-content {
    display: flex;
    flex-direction: column;
    align-items: center;
    gap: var(--space-3);
    text-align: center;
    padding: var(--space-6);
  }

  .NoteEditor__empty-icon {
    display: flex;
    align-items: center;
    justify-content: center;
    width: calc(var(--size-icon-lg) * 2);
    height: calc(var(--size-icon-lg) * 2);
    border-radius: var(--radius-md);
    background-color: var(--muted);
    color: var(--muted-foreground);
  }

  :global(.NoteEditor__empty-icon svg) {
    width: var(--size-icon-lg);
    height: var(--size-icon-lg);
  }

  .NoteEditor__empty-title {
    font-size: var(--text-base);
    font-weight: 500;
    color: var(--editor-foreground);
  }

  .NoteEditor__empty-hint {
    font-size: var(--text-sm);
    color: var(--muted-foreground);
    max-width: calc(var(--space-6) * 10);
  }

  .NoteEditor__empty-actions {
    display: flex;
    align-items: center;
    gap: var(--space-3);
    margin-top: var(--space-2);
  }

  .NoteEditor__empty-shortcut-label {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }
</style>
