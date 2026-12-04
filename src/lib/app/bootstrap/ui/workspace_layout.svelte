<script lang="ts">
  import * as Sidebar from "$lib/components/ui/sidebar/index.js";
  import * as Resizable from "$lib/components/ui/resizable/index.js";
  import ActivityBar from "$lib/app/bootstrap/ui/activity_bar.svelte";
  import WorkspaceSidebar from "$lib/app/bootstrap/ui/workspace_sidebar.svelte";
  import { PathBreadcrumb } from "$lib/features/folder";
  import { NoteEditor, NoteDetailsDialog } from "$lib/features/note";
  import { SecondaryNoteEditor, SplitDropZone } from "$lib/features/tab";
  import WorkbenchTabHost from "$lib/app/bootstrap/ui/workbench_tab_host.svelte";
  import {
    WORKBENCH_LOCATIONS,
    type WorkbenchLocation,
  } from "$lib/app/workbench/workbench_location";
  import {
    location_views,
    reconcile_location,
  } from "$lib/app/workbench/workbench_views";
  import { TabBar } from "$lib/features/tab";
  import { FindInFileBar } from "$lib/features/search";
  import {
    EditorStatusBar,
    resolve_note_width_mode,
  } from "$lib/features/editor";
  import { is_editable_target } from "$lib/shared/utils/editable_target";
  import { HeadingTracker, compute_heading_path } from "$lib/features/outline";
  import { PluginRuntimeContainer } from "$lib/features/plugin";
  import { NoteDiffService, GitDiffView } from "$lib/features/git";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { px_to_min_size } from "$lib/app/bootstrap/pane_min_size";
  import { ACTION_IDS, SIDEBAR_VIEWS } from "$lib/app";

  const { stores, action_registry, services } = use_app_context();

  const note_diff = new NoteDiffService({
    load_diff: (path) => services.git.get_working_diff(path),
    load_diff_at_commit: (path, commit_hash) =>
      services.git.get_diff(`${commit_hash}~1`, commit_hash, path),
  });

  $effect(() => {
    note_diff.set_active_path(stores.editor.open_note?.meta.path ?? null);
  });

  $effect(() => () => note_diff.dispose());

  /* paneforge sizes are percentage-only; convert px floors into live
     minSize percentages so side panels aren't crushed at narrow widths.
     Percent caps stay within the panes' maxSize and keep worst-case
     minSize sums under 100: secondary 45 + primary 15 + editor 25. */
  const SECONDARY_MIN_PX = 220;
  let pane_group_el = $state<HTMLElement | null>(null);
  let pane_group_width = $state(0);

  $effect(() => {
    const el = pane_group_el;
    if (!el) return;
    const observer = new ResizeObserver((entries) => {
      pane_group_width = entries[0]?.contentRect.width ?? 0;
    });
    observer.observe(el);
    return () => observer.disconnect();
  });

  const secondary_min_size = $derived(
    px_to_min_size(SECONDARY_MIN_PX, pane_group_width, 12, 45),
  );

  const split_view_active = $derived(stores.tab.is_split);
  const bottom_panel_open = $derived(stores.ui.is_location_open("panel"));
  const is_vault_mode = $derived(stores.vault.is_vault_mode);

  const zen_mode = $derived(stores.ui.zen_mode);
  const show_chrome = $derived(!stores.ui.zen_mode);
  const show_sidebar = $derived(
    stores.ui.is_location_open("primary") && show_chrome,
  );
  const show_secondary = $derived(
    stores.ui.is_location_open("secondary") && show_chrome,
  );

  const word_count = $derived(stores.editor.cursor?.total_words ?? 0);
  const note_width_mode = $derived(
    resolve_note_width_mode(
      stores.editor.open_note,
      stores.editor.width_mode_overrides,
      stores.ui.editor_settings.editor_width_mode,
    ),
  );
  const line_count = $derived(stores.editor.cursor?.total_lines ?? 0);

  const html_trust_level = $derived.by(() => {
    const tab = stores.tab.active_tab;
    if (!tab || tab.kind !== "document" || tab.file_type !== "html")
      return null;
    return stores.document.get_trust_level(tab.file_path);
  });

  function open_trust_panel(): void {
    stores.ui.show_view("trust");
  }

  let details_dialog_open = $state(false);

  function views_at(location: WorkbenchLocation) {
    return location_views(location, {
      dynamic_sidebar_views: stores.plugin.sidebar_views,
      sidebar_views_config: stores.ui.editor_settings.sidebar_views_config,
      view_location: (id) => stores.ui.view_location(id),
      vault_mode: is_vault_mode,
    });
  }

  const primary_views = $derived(views_at("primary"));
  const secondary_views = $derived(views_at("secondary"));
  const panel_views = $derived(views_at("panel"));

  const views_by_location = $derived({
    primary: primary_views,
    secondary: secondary_views,
    panel: panel_views,
  });

  $effect(() => {
    for (const location of WORKBENCH_LOCATIONS) {
      const change = reconcile_location(
        stores.ui.active_view(location),
        views_by_location[location].map((view) => view.id),
      );
      if (!change) continue;
      stores.ui.set_active_view(location, change.active_view);
      if (change.close) stores.ui.set_location_open(location, false);
    }
  });

  function toggle_sidebar_view(view: string) {
    if (
      stores.ui.is_location_open("primary") &&
      stores.ui.active_view("primary") === view
    ) {
      void action_registry.execute(ACTION_IDS.ui_toggle_sidebar);
      return;
    }
    if (view === SIDEBAR_VIEWS.daily_notes) {
      void action_registry.execute(ACTION_IDS.daily_notes_open_today);
      return;
    }
    void action_registry.execute(ACTION_IDS.ui_set_sidebar_view, view);
  }
</script>

{#if stores.vault.vault}
  <!-- svelte-ignore a11y_no_static_element_interactions -->
  <div
    class="WorkspaceLayout flex h-screen flex-col"
    class:WorkspaceLayout--zen={zen_mode}
    data-sidebar-open={stores.ui.is_location_open("primary")}
    onpointerdown={(e) => {
      if (stores.ui.selected_items.size <= 1) return;
      const target = e.target as HTMLElement;
      if (target.closest(".TreeRow")) return;
      void action_registry.execute(ACTION_IDS.filetree_clear_selection);
    }}
    onfocusin={(e) => {
      if (!stores.ui.editor_settings.vim_nav_enabled) return;
      const target = e.target as HTMLElement;
      const region = target.closest<HTMLElement>("[data-vim-nav-region]");
      if (region) {
        const ctx = region.dataset.vimNavRegion as
          | "file_tree"
          | "tab_bar"
          | "outline";
        stores.vim_nav.set_context(ctx);
      } else if (is_editable_target(target)) {
        stores.vim_nav.set_context("none");
      }
    }}
    onkeydown={(e) => {
      if (zen_mode && e.key === "Escape") {
        void action_registry.execute(ACTION_IDS.ui_toggle_zen_mode);
      }
    }}
  >
    <div class="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      {#if show_chrome}
        <ActivityBar
          sidebar_open={stores.ui.is_location_open("primary")}
          active_view={stores.ui.active_view("primary")}
          configured_views={primary_views}
          on_open_view={toggle_sidebar_view}
          on_move_view={(view_id, location) =>
            void action_registry.execute(ACTION_IDS.ui_move_view, {
              view_id,
              location,
            })}
          on_reset_view_locations={() =>
            void action_registry.execute(ACTION_IDS.ui_reset_view_locations)}
          on_open_help={() =>
            void action_registry.execute(ACTION_IDS.help_open)}
          on_open_settings={() =>
            void action_registry.execute(ACTION_IDS.settings_open)}
        />
      {/if}
      {#snippet sidebar_body()}
        <WorkspaceSidebar views={primary_views} />
      {/snippet}
      <Sidebar.Provider open={show_sidebar} class="flex-1 min-h-0">
        <div class="WorkspaceLayout__panes">
          <div class="WorkspaceLayout__pane-group" bind:this={pane_group_el}>
            <Resizable.PaneGroup direction="horizontal" class="flex-1 min-w-0">
              {#if show_sidebar}
                <Resizable.Pane
                  class="WorkspaceLayout__card"
                  defaultSize={stores.ui.sidebar_pane_size}
                  minSize={15}
                  maxSize={40}
                  order={1}
                  onResize={(size) => (stores.ui.sidebar_pane_size = size)}
                >
                  {@render sidebar_body()}
                </Resizable.Pane>
                <Resizable.Handle />
              {/if}
              <Resizable.Pane minSize={25} order={2}>
                <Sidebar.Inset class="flex h-full min-h-0 flex-col">
                  <Resizable.PaneGroup
                    direction="vertical"
                    class="flex-1 min-h-0"
                  >
                    <Resizable.Pane
                      class="WorkspaceLayout__card"
                      defaultSize={bottom_panel_open
                        ? 100 - stores.ui.bottom_panel_pane_size
                        : 100}
                      minSize={20}
                      order={1}
                    >
                      <div class="flex h-full min-h-0 min-w-0 flex-col">
                        <div class="relative flex min-h-0 flex-1 flex-col">
                          <Resizable.PaneGroup
                            direction={stores.tab.split_direction}
                            class="relative min-h-0 min-w-0 flex-1"
                          >
                            <Resizable.Pane minSize={20} order={1}>
                              <div class="flex h-full min-h-0 min-w-0 flex-col">
                                {#if show_chrome}
                                  <!-- svelte-ignore a11y_no_static_element_interactions -->
                                  <div
                                    data-vim-nav-region="tab_bar"
                                    tabindex="-1"
                                  >
                                    <TabBar />
                                  </div>
                                {/if}
                                {#if show_chrome && stores.editor.open_note}
                                  {@const note_headings =
                                    stores.outline.holds_headings_for(
                                      stores.editor.open_note.meta.path,
                                    )
                                      ? stores.outline.headings
                                      : []}
                                  <PathBreadcrumb
                                    note_path={stores.editor.open_note.meta
                                      .path}
                                    note_title={stores.editor.open_note.meta
                                      .title}
                                    vault_name={stores.vault.vault?.name ??
                                      null}
                                    headings={note_headings}
                                    heading_path={compute_heading_path(
                                      note_headings,
                                      stores.outline.active_heading_id,
                                    )}
                                    on_select_heading={(heading_id) =>
                                      void action_registry.execute(
                                        ACTION_IDS.outline_scroll_to_heading,
                                        heading_id,
                                      )}
                                    on_select_folder={(folder_path) =>
                                      void action_registry.execute(
                                        ACTION_IDS.filetree_reveal_folder,
                                        folder_path,
                                      )}
                                    on_reveal_note={(note_path) =>
                                      void action_registry.execute(
                                        ACTION_IDS.filetree_reveal_note,
                                        note_path,
                                      )}
                                  />
                                {/if}
                                {#if show_chrome && stores.editor.open_note}
                                  <div class="NoteDiffBar">
                                    <button
                                      type="button"
                                      class="NoteDiffBar__toggle"
                                      class:NoteDiffBar__toggle--active={note_diff.diff_mode}
                                      data-testid="note-diff-toggle"
                                      aria-pressed={note_diff.diff_mode}
                                      title="Toggle note-relative diff"
                                      onclick={() => void note_diff.toggle()}
                                    >
                                      Diff
                                    </button>
                                  </div>
                                {/if}
                                <div
                                  class="relative flex min-h-0 flex-1 flex-col"
                                >
                                  <FindInFileBar
                                    open={stores.ui.find_in_file.open}
                                    query={stores.ui.find_in_file.query}
                                    match_count={stores.search.find_match_count}
                                    selected_match_index={stores.ui.find_in_file
                                      .selected_match_index}
                                    show_replace={stores.ui.find_in_file
                                      .show_replace}
                                    replace_text={stores.ui.find_in_file
                                      .replace_text}
                                    case_sensitive={stores.ui.find_in_file
                                      .case_sensitive}
                                    whole_word={stores.ui.find_in_file
                                      .whole_word}
                                    scope={stores.ui.find_in_file.scope}
                                    scope_available={stores.ui.find_in_file
                                      .scope_range !== null}
                                    on_query_change={(query: string) =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_set_query,
                                        query,
                                      )}
                                    on_next={() =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_next,
                                      )}
                                    on_prev={() =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_prev,
                                      )}
                                    on_close={() =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_close,
                                      )}
                                    on_toggle_replace={() =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_toggle_replace,
                                      )}
                                    on_toggle_case={() =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_toggle_case,
                                      )}
                                    on_toggle_whole_word={() =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_toggle_whole_word,
                                      )}
                                    on_toggle_scope={() =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_toggle_scope,
                                      )}
                                    on_replace_text_change={(text: string) =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_set_replace_text,
                                        text,
                                      )}
                                    on_replace_one={() =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_replace_one,
                                      )}
                                    on_replace_all={() =>
                                      void action_registry.execute(
                                        ACTION_IDS.find_in_file_replace_all,
                                      )}
                                  />
                                  <!-- svelte-ignore a11y_click_events_have_key_events -->
                                  <!-- svelte-ignore a11y_no_static_element_interactions -->
                                  <div
                                    class="EditorPane"
                                    class:EditorPane--focused={split_view_active &&
                                      stores.tab.active_pane === "primary"}
                                    onclick={() => {
                                      if (split_view_active) {
                                        void action_registry.execute(
                                          ACTION_IDS.tab_set_active_pane,
                                          "primary",
                                        );
                                      }
                                    }}
                                  >
                                    <NoteEditor />
                                    {#if stores.editor.open_note}
                                      <HeadingTracker />
                                    {/if}
                                    {#if note_diff.diff_mode}
                                      <div
                                        class="NoteDiffOverlay"
                                        data-testid="note-diff-view"
                                      >
                                        <GitDiffView
                                          diff={note_diff.diff_content}
                                        />
                                      </div>
                                    {/if}
                                  </div>
                                </div>
                              </div>
                            </Resizable.Pane>
                            {#if split_view_active}
                              <Resizable.Handle />
                              <Resizable.Pane
                                defaultSize={stores.ui.editor_split_pane_size}
                                minSize={20}
                                order={2}
                                onResize={(size) =>
                                  (stores.ui.editor_split_pane_size = size)}
                              >
                                <div
                                  class="flex h-full min-h-0 min-w-0 flex-col"
                                >
                                  {#if show_chrome}
                                    <TabBar pane="secondary" />
                                  {/if}
                                  <div
                                    class="EditorPane min-h-0 flex-1"
                                    class:EditorPane--focused={stores.tab
                                      .active_pane === "secondary"}
                                  >
                                    <SecondaryNoteEditor />
                                  </div>
                                </div>
                              </Resizable.Pane>
                            {/if}
                            <SplitDropZone />
                          </Resizable.PaneGroup>
                        </div>
                      </div>
                    </Resizable.Pane>
                    {#if bottom_panel_open}
                      <Resizable.Handle />
                      <Resizable.Pane
                        class="WorkspaceLayout__card"
                        defaultSize={stores.ui.bottom_panel_pane_size}
                        minSize={10}
                        maxSize={80}
                        order={2}
                        onResize={(size) =>
                          (stores.ui.bottom_panel_pane_size = size)}
                      >
                        <WorkbenchTabHost
                          location="panel"
                          views={panel_views}
                        />
                      </Resizable.Pane>
                    {/if}
                  </Resizable.PaneGroup>
                </Sidebar.Inset>
              </Resizable.Pane>
              {#if show_secondary}
                <Resizable.Handle />
                <Resizable.Pane
                  class="WorkspaceLayout__card"
                  defaultSize={stores.ui.context_rail_pane_size}
                  minSize={secondary_min_size}
                  maxSize={45}
                  order={3}
                  onResize={(size) => (stores.ui.context_rail_pane_size = size)}
                >
                  <WorkbenchTabHost
                    location="secondary"
                    views={secondary_views}
                  />
                </Resizable.Pane>
              {/if}
            </Resizable.PaneGroup>
          </div>
        </div>
      </Sidebar.Provider>
    </div>
    {#if show_chrome}
      <EditorStatusBar
        cursor_info={stores.editor.cursor}
        {word_count}
        {line_count}
        has_note={!!stores.editor.open_note}
        last_saved_at={stores.editor.last_saved_at}
        index_progress={is_vault_mode
          ? stores.search.index_progress
          : { status: "idle", indexed: 0, total: 0, error: null }}
        is_reindex_pending={is_vault_mode &&
          stores.op.is_pending("vault.reindex")}
        embedding_progress={is_vault_mode
          ? stores.search.embedding_progress
          : {
              status: "idle",
              phase: null,
              embedded: 0,
              total: 0,
              error: null,
            }}
        vault_name={stores.vault.vault?.name ?? null}
        git_enabled={is_vault_mode && stores.git.enabled}
        git_branch={is_vault_mode ? stores.git.branch : ""}
        git_is_dirty={is_vault_mode && stores.git.is_dirty}
        git_pending_files={is_vault_mode ? stores.git.pending_files : 0}
        git_sync_status={is_vault_mode ? stores.git.sync_status : "idle"}
        git_has_remote={is_vault_mode && stores.git.has_remote}
        git_is_fetching={is_vault_mode && stores.op.is_pending("git.fetch")}
        git_ahead={is_vault_mode ? stores.git.ahead : 0}
        git_behind={is_vault_mode ? stores.git.behind : 0}
        git_conflicts={is_vault_mode ? stores.git.conflict_count : 0}
        on_conflicts_click={() =>
          void action_registry.execute(ACTION_IDS.git_open_history)}
        assistant_runs={stores.assistant_runs.all}
        on_assistant_stop={(run_id) =>
          void action_registry.execute(ACTION_IDS.assistant_stop_run, run_id)}
        assistant_pending_proposals={stores.assistant_proposals.pending.length}
        on_assistant_open_proposals={() =>
          void action_registry.execute(ACTION_IDS.assistant_open_proposals)}
        on_assistant_open_session={(session_id) =>
          void action_registry.execute(
            ACTION_IDS.assistant_open_session,
            session_id,
          )}
        on_assistant_clear_runs={() =>
          void action_registry.execute(ACTION_IDS.assistant_clear_runs)}
        color_scheme={stores.ui.active_theme.color_scheme}
        on_theme_toggle={() =>
          void action_registry.execute(
            ACTION_IDS.theme_commit_color_scheme_preference,
            stores.ui.active_theme.color_scheme === "dark" ? "light" : "dark",
          )}
        is_repairing_links={is_vault_mode &&
          stores.op.is_pending("links.repair")}
        link_repair_message={is_vault_mode
          ? stores.op.get("links.repair").message
          : null}
        on_vault_click={() =>
          void action_registry.execute(ACTION_IDS.vault_request_change)}
        on_info_click={() => (details_dialog_open = true)}
        on_git_click={() =>
          void action_registry.execute(ACTION_IDS.git_open_history)}
        on_git_fetch={() => void action_registry.execute(ACTION_IDS.git_fetch)}
        on_git_push={() => void action_registry.execute(ACTION_IDS.git_push)}
        on_git_pull={() => void action_registry.execute(ACTION_IDS.git_pull)}
        on_git_sync={() => void action_registry.execute(ACTION_IDS.git_sync)}
        on_git_add_remote={() =>
          void action_registry.execute(ACTION_IDS.git_add_remote)}
        on_sync_click={() =>
          void action_registry.execute(ACTION_IDS.vault_sync_index)}
        lint_is_running={stores.lint.is_running}
        lint_error_count={stores.diagnostics.error_count}
        lint_warning_count={stores.diagnostics.warning_count}
        on_lint_click={() =>
          void action_registry.execute(ACTION_IDS.lint_toggle_problems)}
        on_lint_format_click={() =>
          void action_registry.execute(ACTION_IDS.lint_format_file)}
        editor_mode={stores.editor.editor_mode}
        split_view={stores.editor.split_view}
        on_split_toggle={() =>
          void action_registry.execute(ACTION_IDS.editor_toggle_split_view)}
        width_mode={note_width_mode}
        on_width_toggle={() =>
          void action_registry.execute(
            note_width_mode === "wide"
              ? ACTION_IDS.editor_set_width_normal
              : ACTION_IDS.editor_set_width_wide,
          )}
        status_bar_items={stores.plugin.status_bar_items}
        on_mode_toggle={() =>
          void action_registry.execute(ACTION_IDS.editor_toggle_mode)}
        show_line_numbers={stores.ui.editor_settings.source_editor_line_numbers}
        on_line_numbers_toggle={() =>
          void action_registry.execute(ACTION_IDS.editor_toggle_line_numbers)}
        zoom_percent={stores.editor.zoom_percent}
        on_zoom_reset={() =>
          void action_registry.execute(ACTION_IDS.editor_zoom_reset)}
        vim_nav_enabled={stores.ui.editor_settings.vim_nav_enabled}
        vim_nav_context={stores.vim_nav.active_context}
        vim_nav_pending_keys={stores.vim_nav.pending_keys}
        on_vim_nav_cheatsheet={() =>
          void action_registry.execute(ACTION_IDS.vim_nav_cheatsheet_toggle)}
        {html_trust_level}
        on_html_trust_click={open_trust_panel}
        hidden_items={stores.ui.editor_settings.status_bar_hidden_items}
        on_hidden_items_change={(ids) =>
          void action_registry.execute(
            ACTION_IDS.ui_set_status_bar_hidden_items,
            ids,
          )}
        notification_store={stores.notification}
      />
    {/if}

    <PluginRuntimeContainer />
  </div>

  <NoteDetailsDialog
    open={details_dialog_open}
    note={stores.editor.open_note}
    {word_count}
    {line_count}
    on_close={() => (details_dialog_open = false)}
  />
{/if}

<style>
  /* Snapshot the pre-wide-override width at the zen root so the
     [data-width-mode="wide"] --editor-max-width override on descendant
     editors cannot widen zen mode */
  .WorkspaceLayout--zen {
    --zen-editor-max-width: var(--editor-max-width);
  }

  .WorkspaceLayout--zen :global(.cm-editor) {
    max-width: var(--zen-editor-max-width);
    margin-inline: auto;
  }

  .EditorPane {
    position: relative;
    height: 100%;
    min-width: 0;
    min-height: 0;
    overflow: hidden;
  }

  .EditorPane--focused {
    box-shadow: inset 0 0 0 1px var(--focus-ring);
  }

  .NoteDiffBar {
    display: flex;
    justify-content: flex-end;
    padding-inline: var(--space-3);
  }

  .NoteDiffBar__toggle {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    padding: var(--space-1) var(--space-2);
    border-radius: var(--radius-md);
    color: var(--muted-foreground);
    font-size: var(--text-xs);
  }

  .NoteDiffBar__toggle:hover {
    background-color: var(--muted);
  }

  .NoteDiffBar__toggle--active {
    color: var(--accent-foreground);
    background-color: var(--accent);
  }

  .NoteDiffOverlay {
    position: absolute;
    inset: 0;
    z-index: 5;
    overflow: auto;
    background-color: var(--background);
    padding: var(--space-4);
  }

  :global(.StarredGroupLabel) {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding-inline: var(--space-4);
  }

  :global(.StarredGroupLabel__icon) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  :global([data-panel-style="floating"]) .WorkspaceLayout {
    background-color: var(--window-bg);
  }

  :global([data-panel-style="floating"]) .WorkspaceLayout__panes {
    gap: var(--space-1-5);
    padding: 0 0 var(--space-1-5) var(--space-1-5);
  }

  :global([data-panel-style="floating"]) .WorkspaceLayout__pane-group {
    padding-inline-end: 0;
  }

  :global([data-panel-style="floating"] .WorkspaceLayout__card) {
    overflow: hidden;
    border: 1px solid var(--border);
    border-radius: var(--panel-radius);
    background-color: var(--background);
  }

  :global([data-panel-style="floating"] [data-slot="resizable-handle"]) {
    width: var(--space-1-5);
    background-color: transparent;
  }

  :global(
    [data-panel-style="floating"]
      [data-slot="resizable-handle"][data-direction="vertical"]
  ) {
    width: 100%;
    height: var(--space-1-5);
  }

  .WorkspaceLayout__panes {
    position: relative;
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
  }

  .WorkspaceLayout__pane-group {
    display: flex;
    flex: 1;
    min-width: 0;
    min-height: 0;
  }
</style>
