<script lang="ts">
  import type { Snippet } from "svelte";
  import {
    ChevronsLeftRight,
    ChevronsRightLeft,
    Info,
    FolderOpen,
    RefreshCw,
    ShieldCheck,
    ShieldAlert,
    Shield,
    Sun,
    Moon,
    TriangleAlert,
  } from "@lucide/svelte";
  import * as Tooltip from "$lib/components/ui/tooltip/index.js";
  import { GitStatusWidget } from "$lib/features/git";
  import { AssistantPresence } from "$lib/features/assistant";
  import type { RunId, RunRecord } from "$lib/features/assistant";
  import { LintStatusIndicator } from "$lib/features/lint";
  import { format_relative_time } from "$lib/shared/utils/relative_time";
  import type { CursorInfo } from "$lib/shared/types/editor";
  import type { IndexProgress } from "$lib/features/search";
  import type { GitSyncStatus } from "$lib/features/git";
  import type { StatusBarItem } from "$lib/features/plugin";
  import type { TrustLevel } from "$lib/features/document";
  import { VimNavStatusIndicator } from "$lib/features/vim_nav";
  import type { NavContext } from "$lib/features/vim_nav";
  import { NotificationBell } from "$lib/features/notification";
  import type { NotificationStore } from "$lib/features/notification";
  import StatusBarMenu from "./status_bar_menu.svelte";
  import {
    status_bar_item_defs,
    plugin_status_bar_item_id,
    toggle_hidden_status_bar_item,
    visible_status_bar_item_ids,
    type BuiltInStatusBarItemId,
  } from "../domain/status_bar_items";

  interface Props {
    cursor_info: CursorInfo | null;
    word_count: number;
    line_count: number;
    has_note: boolean;
    last_saved_at: number | null;
    index_progress: IndexProgress;
    is_reindex_pending: boolean;
    // structural copy of search's EmbeddingProgress; layering rules forbid a
    // deep import and the barrel does not export it yet
    embedding_progress: {
      status: "idle" | "embedding" | "completed" | "failed";
      phase: "blocks" | "notes" | null;
      embedded: number;
      total: number;
      error: string | null;
    };
    vault_name: string | null;
    is_browse_mode: boolean;
    on_promote_to_vault: () => void;
    git_enabled: boolean;
    git_branch: string;
    git_is_dirty: boolean;
    git_pending_files: number;
    git_sync_status: GitSyncStatus;
    git_has_remote: boolean;
    git_is_fetching: boolean;
    git_ahead: number;
    git_behind: number;
    git_conflicts: number;
    on_conflicts_click: () => void;
    is_repairing_links: boolean;
    link_repair_message: string | null;
    editor_mode: import("$lib/shared/types/editor").EditorMode;
    split_view: boolean;
    on_split_toggle: () => void;
    width_mode: import("$lib/shared/types/editor_settings").EditorWidthMode;
    on_width_toggle: () => void;
    lint_is_running: boolean;
    lint_error_count: number;
    lint_warning_count: number;
    on_lint_click: () => void;
    on_lint_format_click: () => void;
    status_bar_items?: StatusBarItem[];
    on_vault_click: () => void;
    on_info_click: () => void;
    on_git_click: () => void;
    on_git_fetch: () => void;
    on_git_push: () => void;
    on_git_pull: () => void;
    on_git_sync: () => void;
    on_git_add_remote: () => void;
    on_sync_click: () => void;
    on_embedding_retry: () => void;
    on_mode_toggle: () => void;
    show_line_numbers: boolean;
    on_line_numbers_toggle: () => void;
    zoom_percent: number;
    on_zoom_reset: () => void;
    vim_nav_enabled: boolean;
    vim_nav_context: NavContext;
    vim_nav_pending_keys: string;
    on_vim_nav_cheatsheet: () => void;
    html_trust_level: TrustLevel | null;
    on_html_trust_click: () => void;
    hidden_items: string[];
    on_hidden_items_change: (ids: string[]) => void;
    notification_store: NotificationStore;
    color_scheme: "light" | "dark";
    on_theme_toggle: () => void;
    assistant_runs: RunRecord[];
    on_assistant_stop: (run_id: RunId) => void;
    assistant_pending_proposals?: number;
    on_assistant_open_proposals?: (() => void) | undefined;
    on_assistant_open_session?: ((session_id: string) => void) | undefined;
    on_assistant_clear_runs?: (() => void) | undefined;
  }

  let {
    cursor_info,
    word_count,
    line_count,
    has_note,
    last_saved_at,
    index_progress,
    is_reindex_pending,
    embedding_progress,
    vault_name,
    is_browse_mode,
    on_promote_to_vault,
    git_enabled,
    git_branch,
    git_is_dirty,
    git_pending_files,
    git_sync_status,
    git_has_remote,
    git_is_fetching,
    git_ahead,
    git_behind,
    git_conflicts,
    on_conflicts_click,
    is_repairing_links,
    link_repair_message,
    editor_mode,
    lint_is_running,
    lint_error_count,
    lint_warning_count,
    on_lint_click,
    on_lint_format_click,
    status_bar_items = [],
    on_vault_click,
    on_info_click,
    on_git_click,
    on_git_fetch,
    on_git_push,
    on_git_pull,
    on_git_sync,
    on_git_add_remote,
    on_sync_click,
    on_embedding_retry,
    on_mode_toggle,
    split_view,
    on_split_toggle,
    width_mode,
    on_width_toggle,
    show_line_numbers,
    on_line_numbers_toggle,
    zoom_percent,
    on_zoom_reset,
    vim_nav_enabled,
    vim_nav_context,
    vim_nav_pending_keys,
    on_vim_nav_cheatsheet,
    html_trust_level,
    on_html_trust_click,
    hidden_items,
    on_hidden_items_change,
    notification_store,
    color_scheme,
    on_theme_toggle,
    assistant_runs,
    on_assistant_stop,
    assistant_pending_proposals = 0,
    on_assistant_open_proposals = undefined,
    on_assistant_open_session = undefined,
    on_assistant_clear_runs = undefined,
  }: Props = $props();

  const line = $derived(cursor_info?.line ?? null);
  const column = $derived(cursor_info?.column ?? null);
  const is_indexing = $derived(index_progress.status === "indexing");
  const show_index_counts = $derived(
    index_progress.total > 1 || index_progress.indexed > 0,
  );

  const embedding_phase_label = $derived(
    embedding_progress.phase === "blocks" ? "sections" : "notes",
  );

  let show_completed = $state(false);
  let completed_timer: ReturnType<typeof setTimeout> | null = null;

  $effect(() => {
    if (index_progress.status === "completed") {
      show_completed = true;
      completed_timer = setTimeout(() => {
        show_completed = false;
      }, 3000);
    }
    return () => {
      if (completed_timer) {
        clearTimeout(completed_timer);
      }
    };
  });

  let tick = $state(Date.now());

  $effect(() => {
    if (!last_saved_at) return;
    tick = Date.now();
    const handle = setInterval(() => {
      tick = Date.now();
    }, 30_000);
    return () => clearInterval(handle);
  });

  const saved_label = $derived(
    last_saved_at ? `Saved ${format_relative_time(last_saved_at, tick)}` : null,
  );

  let inner_width = $state(1920);
  const compact = $derived(inner_width <= 1000);

  const plugin_items_by_id = $derived(
    new Map(
      status_bar_items.map((item) => [
        plugin_status_bar_item_id(item.id),
        item,
      ]),
    ),
  );
  const item_defs = $derived(
    status_bar_item_defs(status_bar_items.map((item) => item.id)),
  );

  const index_failed = $derived(index_progress.status === "failed");
  const present_ids = $derived.by(() => {
    const conditions: Record<string, boolean> = {
      browse_mode: is_browse_mode,
      git: git_enabled,
      git_conflicts: git_conflicts > 0,
      vim_nav: vim_nav_enabled,
      html_trust: html_trust_level !== null,
      zoom: zoom_percent !== 100,
      saved: saved_label !== null,
      link_repair: is_repairing_links,
      indexing:
        is_indexing || is_reindex_pending || index_failed || show_completed,
      embedding:
        embedding_progress.status === "embedding" ||
        embedding_progress.status === "failed",
    };
    return new Set(
      item_defs.map((def) => def.id).filter((id) => conditions[id] ?? true),
    );
  });
  const failing_ids = $derived(
    new Set<string>([
      ...(git_conflicts > 0 ? ["git_conflicts"] : []),
      ...(index_failed ? ["indexing"] : []),
      ...(embedding_progress.status === "failed" ? ["embedding"] : []),
    ]),
  );
  const item_state = $derived({
    present: present_ids,
    failing: failing_ids,
    hidden: hidden_items,
  });
  const left_ids = $derived(
    visible_status_bar_item_ids(item_defs, "left", item_state),
  );
  const right_ids = $derived(
    visible_status_bar_item_ids(item_defs, "right", item_state),
  );

  const built_in_items = {
    vault: vault_item,
    browse_mode: browse_mode_item,
    git: git_item,
    git_conflicts: git_conflicts_item,
    problems: problems_item,
    note_info: note_info_item,
    vim_nav: vim_nav_item,
    html_trust: html_trust_item,
    assistant: assistant_item,
    cursor: cursor_item,
    word_count: word_count_item,
    editor_mode: editor_mode_item,
    split: split_item,
    width: width_item,
    line_numbers: line_numbers_item,
    zoom: zoom_item,
    saved: saved_item,
    link_repair: link_repair_item,
    indexing: indexing_item,
    embedding: embedding_item,
    theme_mode: theme_mode_item,
    notifications: notifications_item,
  } satisfies Record<BuiltInStatusBarItemId, Snippet>;
</script>

<svelte:window bind:innerWidth={inner_width} />

{#snippet separator()}
  <span class="StatusBar__separator" aria-hidden="true"></span>
{/snippet}

{#snippet vault_item()}
  <button
    type="button"
    class="StatusBar__vault-action"
    data-testid="status-vault"
    onclick={on_vault_click}
    disabled={!vault_name}
    aria-label="Switch vault"
  >
    <FolderOpen />
    <span>{vault_name ?? "--"}</span>
  </button>
{/snippet}

{#snippet browse_mode_item()}
  <Tooltip.Provider delayDuration={0}>
    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            class="StatusBar__item StatusBar__item--clickable StatusBar__browse-mode"
            data-testid="status-browse-mode"
            onclick={on_promote_to_vault}
            aria-label="Browse mode — use this folder as a vault"
          >
            Browse mode
          </button>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="top" sideOffset={4}>
        Search, Git, and saved tabs are off. Click to use this folder as a
        vault.
      </Tooltip.Content>
    </Tooltip.Root>
  </Tooltip.Provider>
{/snippet}

{#snippet git_item()}
  <GitStatusWidget
    enabled={git_enabled}
    {compact}
    branch={git_branch}
    is_dirty={git_is_dirty}
    pending_files={git_pending_files}
    sync_status={git_sync_status}
    has_remote={git_has_remote}
    is_fetching={git_is_fetching}
    ahead={git_ahead}
    behind={git_behind}
    on_click={on_git_click}
    on_fetch={on_git_fetch}
    on_push={on_git_push}
    on_pull={on_git_pull}
    on_sync={on_git_sync}
    on_add_remote={on_git_add_remote}
  />
{/snippet}

{#snippet git_conflicts_item()}
  <button
    type="button"
    class="StatusBar__badge StatusBar__badge--conflict"
    data-testid="status-conflict-count"
    onclick={on_conflicts_click}
    aria-label="{git_conflicts} merge {git_conflicts === 1
      ? 'conflict'
      : 'conflicts'} — open Source Control"
  >
    <TriangleAlert />
    <span
      >{git_conflicts}
      {git_conflicts === 1 ? "conflict" : "conflicts"}</span
    >
  </button>
{/snippet}

{#snippet problems_item()}
  <LintStatusIndicator
    error_count={lint_error_count}
    warning_count={lint_warning_count}
    is_running={lint_is_running}
    on_click={on_lint_click}
    on_format_click={on_lint_format_click}
  />
{/snippet}

{#snippet note_info_item()}
  <button
    type="button"
    class="StatusBar__action"
    data-testid="status-note-info"
    onclick={on_info_click}
    disabled={!has_note}
    aria-label="Note details"
  >
    <Info />
  </button>
{/snippet}

{#snippet vim_nav_item()}
  <VimNavStatusIndicator
    active_context={vim_nav_context}
    pending_keys={vim_nav_pending_keys}
    on_click={on_vim_nav_cheatsheet}
  />
{/snippet}

{#snippet html_trust_item()}
  <Tooltip.Provider delayDuration={0}>
    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            class="StatusBar__item StatusBar__item--clickable StatusBar__trust StatusBar__trust--{html_trust_level ===
            'live+net'
              ? 'live-net'
              : html_trust_level}"
            data-testid="status-trust"
            onclick={on_html_trust_click}
            aria-label="HTML trust: {html_trust_level}"
          >
            {#if html_trust_level === "safe"}
              <Shield class="StatusBar__trust-icon" />
              <span>Safe</span>
            {:else if html_trust_level === "live"}
              <ShieldCheck class="StatusBar__trust-icon" />
              <span>Live</span>
            {:else}
              <ShieldAlert class="StatusBar__trust-icon" />
              <span>Live + Net</span>
            {/if}
          </button>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="top" sideOffset={4}>
        HTML trust level — click to manage
      </Tooltip.Content>
    </Tooltip.Root>
  </Tooltip.Provider>
{/snippet}

{#snippet assistant_item()}
  <AssistantPresence
    runs={assistant_runs}
    on_stop={on_assistant_stop}
    pending_proposal_count={assistant_pending_proposals}
    on_open_proposals={on_assistant_open_proposals}
    on_open_session={on_assistant_open_session}
    on_clear={on_assistant_clear_runs}
  />
{/snippet}

{#snippet cursor_item()}
  <span class="StatusBar__item" data-testid="status-cursor">
    Ln {line ?? "--"}, Col {column ?? "--"}
  </span>
{/snippet}

{#snippet word_count_item()}
  <Tooltip.Provider delayDuration={0}>
    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <span {...props} class="StatusBar__item">
            {has_note ? word_count : "--"}<span class="StatusBar__words-label"
              >&nbsp;words</span
            >
          </span>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="top" sideOffset={4}>
        {has_note ? line_count : "--"} lines
      </Tooltip.Content>
    </Tooltip.Root>
  </Tooltip.Provider>
{/snippet}

{#snippet editor_mode_item()}
  <button
    type="button"
    class="StatusBar__mode-toggle"
    data-testid="status-mode-toggle"
    onclick={on_mode_toggle}
    aria-label="Toggle editor mode"
  >
    {editor_mode === "visual"
      ? "Visual"
      : editor_mode === "source"
        ? "Source"
        : "Read-only"}
  </button>
{/snippet}

{#snippet split_item()}
  <button
    type="button"
    class="StatusBar__mode-toggle"
    class:StatusBar__mode-toggle--active={split_view}
    data-testid="status-split-toggle"
    onclick={on_split_toggle}
    aria-label="Toggle split view"
    disabled={editor_mode === "read_only"}
  >
    Split
  </button>
{/snippet}

{#snippet width_item()}
  <Tooltip.Provider delayDuration={0}>
    <Tooltip.Root>
      <Tooltip.Trigger>
        {#snippet child({ props })}
          <button
            {...props}
            type="button"
            class="StatusBar__mode-toggle"
            class:StatusBar__mode-toggle--active={width_mode === "wide"}
            data-testid="status-width-toggle"
            onclick={on_width_toggle}
            aria-label="Toggle note width"
            disabled={!has_note}
          >
            {#if width_mode === "wide"}
              <ChevronsRightLeft />
            {:else}
              <ChevronsLeftRight />
            {/if}
          </button>
        {/snippet}
      </Tooltip.Trigger>
      <Tooltip.Content side="top" sideOffset={4}>
        {width_mode === "wide"
          ? "Note width: wide — switch to normal"
          : "Note width: normal — switch to wide"}
      </Tooltip.Content>
    </Tooltip.Root>
  </Tooltip.Provider>
{/snippet}

{#snippet line_numbers_item()}
  <button
    type="button"
    class="StatusBar__mode-toggle"
    class:StatusBar__mode-toggle--dimmed={!show_line_numbers}
    data-testid="status-line-numbers"
    onclick={on_line_numbers_toggle}
    aria-label="Toggle line numbers"
    aria-pressed={show_line_numbers}
  >
    Ln#
  </button>
{/snippet}

{#snippet zoom_item()}
  <button
    type="button"
    class="StatusBar__mode-toggle"
    data-testid="status-zoom"
    title="Click to reset zoom"
    onclick={on_zoom_reset}
    aria-label="Reset zoom to 100%"
  >
    {zoom_percent}%
  </button>
{/snippet}

{#snippet saved_item()}
  <span class="StatusBar__item StatusBar__item--saved">{saved_label}</span>
{/snippet}

{#snippet link_repair_item()}
  <span class="StatusBar__item StatusBar__item--repairing">
    <RefreshCw class="StatusBar__spinner" />
    <span>{link_repair_message ?? "Repairing links..."}</span>
  </span>
{/snippet}

{#snippet indexing_item()}
  {#if is_indexing}
    <span class="StatusBar__item StatusBar__item--indexing">
      <RefreshCw class="StatusBar__spinner" />
      {#if show_index_counts}
        <span>Indexing {index_progress.indexed}/{index_progress.total}</span>
      {:else}
        <span>Indexing...</span>
      {/if}
    </span>
  {:else if is_reindex_pending}
    <span class="StatusBar__item StatusBar__item--indexing">
      <RefreshCw class="StatusBar__spinner" />
      <span>Indexing...</span>
    </span>
  {:else if index_progress.status === "failed"}
    <button
      type="button"
      class="StatusBar__item StatusBar__item--failed StatusBar__item--clickable"
      onclick={on_sync_click}
      aria-label="Index failed — click to retry"
    >
      <span>Index failed — retry</span>
    </button>
  {:else}
    <span class="StatusBar__item StatusBar__item--completed">
      <span>Indexed</span>
    </span>
  {/if}
{/snippet}

{#snippet embedding_item()}
  {#if embedding_progress.status === "embedding"}
    <span class="StatusBar__item StatusBar__item--indexing">
      <RefreshCw class="StatusBar__spinner" />
      {#if embedding_progress.total > 0}
        <span>
          Embedding {embedding_phase_label}
          {embedding_progress.embedded}/{embedding_progress.total}
        </span>
      {:else}
        <span>Embedding...</span>
      {/if}
    </span>
  {:else}
    <button
      type="button"
      class="StatusBar__item StatusBar__item--failed StatusBar__item--clickable"
      title={embedding_progress.error ?? undefined}
      onclick={on_embedding_retry}
      aria-label="Embedding failed — click to retry"
    >
      <span>Embedding failed — retry</span>
    </button>
  {/if}
{/snippet}

{#snippet theme_mode_item()}
  <button
    type="button"
    class="StatusBar__badge"
    data-testid="status-theme-mode"
    onclick={on_theme_toggle}
    aria-label="Switch to {color_scheme === 'dark' ? 'light' : 'dark'} theme"
  >
    {#if color_scheme === "dark"}
      <Sun />
    {:else}
      <Moon />
    {/if}
  </button>
{/snippet}

{#snippet notifications_item()}
  <NotificationBell store={notification_store} />
{/snippet}

{#snippet section(ids: string[])}
  {#each ids as id, index (id)}
    {#if index > 0}
      {@render separator()}
    {/if}
    <span class="StatusBar__slot" data-status-item={id}>
      {#if id.startsWith("plugin:")}
        {@const plugin_item = plugin_items_by_id.get(id)}
        {#if plugin_item}
          <plugin_item.component {...plugin_item.props} />
        {/if}
      {:else}
        {@render built_in_items[id as BuiltInStatusBarItemId]()}
      {/if}
    </span>
  {/each}
{/snippet}

<StatusBarMenu
  defs={item_defs}
  hidden={hidden_items}
  on_toggle={(id) =>
    on_hidden_items_change(toggle_hidden_status_bar_item(hidden_items, id))}
>
  <div
    class="StatusBar"
    class:StatusBar--compact={compact}
    data-testid="status-bar"
  >
    <div class="StatusBar__section">
      {@render section(left_ids)}
    </div>
    <div class="StatusBar__section">
      {@render section(right_ids)}
    </div>
  </div>
</StatusBarMenu>

<style>
  .StatusBar {
    display: flex;
    align-items: center;
    justify-content: space-between;
    height: var(--size-status-bar);
    padding-inline: var(--space-3);
    font-size: var(--text-xs);
    white-space: nowrap;
    min-width: 0;
    overflow: hidden;
    font-weight: var(--weight-medium);
    font-feature-settings: "tnum" 1;
    flex-shrink: 0;
    box-shadow: var(--hairline-top);
    background-color: var(--statusbar-bg);
    color: var(--statusbar-fg);
  }

  .StatusBar__section {
    display: flex;
    align-items: center;
    gap: var(--space-2);
  }

  .StatusBar__item {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }

  .StatusBar__item--indexing {
    opacity: 1;
  }

  .StatusBar__item--repairing {
    opacity: 1;
  }

  .StatusBar__item--failed {
    color: var(--destructive);
  }

  .StatusBar__item--clickable {
    transition: color var(--duration-fast) var(--ease-default);
  }

  .StatusBar__item--clickable:hover {
    opacity: 1;
  }

  .StatusBar__trust {
    background: none;
    border: none;
    padding: 0 var(--space-1);
    border-radius: var(--radius-sm);
  }

  .StatusBar__browse-mode {
    font-weight: 500;
    white-space: nowrap;
  }

  .StatusBar__trust--safe {
    color: var(--muted-foreground);
  }

  .StatusBar__trust--live {
    color: var(--primary);
  }

  .StatusBar__trust--live-net {
    color: var(--warning, var(--chart-4));
  }

  :global(.StatusBar__trust-icon) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  .StatusBar__separator {
    width: 1px;
    height: var(--space-2-5);
    background-color: currentColor;
    opacity: 0.2;
  }

  .StatusBar__vault-action {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    max-width: 14rem;
    padding-inline: var(--space-2);
    border-radius: var(--radius-sm);
    color: var(--foreground);
    font-weight: var(--weight-medium);
    transition: background-color var(--duration-fast) var(--ease-default);
  }

  .StatusBar__vault-action > span {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .StatusBar__vault-action:focus-visible {
    opacity: 1;
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }

  .StatusBar__vault-action:disabled {
    opacity: 0.4;
    cursor: default;
  }

  .StatusBar__action {
    display: flex;
    align-items: center;
    justify-content: center;
    width: var(--size-touch-xs);
    height: var(--size-touch-xs);
    border-radius: var(--radius-sm);
    transition: background-color var(--duration-fast) var(--ease-default);
  }

  .StatusBar__vault-action:hover:not(:disabled),
  .StatusBar__action:hover:not(:disabled) {
    background-color: color-mix(in oklch, var(--statusbar-fg) 10%, transparent);
  }

  .StatusBar__action:focus-visible {
    opacity: 1;
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }

  .StatusBar__action:disabled {
    opacity: 0.4;
    cursor: not-allowed;
  }

  .StatusBar__slot {
    display: contents;
  }

  .StatusBar__mode-toggle {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    height: var(--size-touch-xs);
    padding-inline: var(--space-2);
    border-radius: var(--radius-sm);
    font-size: var(--text-xs);
    transition: background-color var(--duration-fast) var(--ease-default);
  }

  .StatusBar__mode-toggle:hover {
    background-color: color-mix(in oklch, var(--statusbar-fg) 10%, transparent);
  }

  .StatusBar__mode-toggle--dimmed {
    opacity: 0.5;
  }

  .StatusBar__mode-toggle--active {
    color: var(--foreground);
  }

  .StatusBar__badge {
    display: inline-flex;
    align-items: center;
    gap: var(--space-1);
    height: var(--size-touch-xs);
    padding-inline: var(--space-2);
    border-radius: var(--radius-sm);
    transition:
      background-color var(--duration-fast) var(--ease-default),
      color var(--duration-fast) var(--ease-default);
  }

  .StatusBar__badge:hover {
    background-color: color-mix(in oklch, var(--statusbar-fg) 10%, transparent);
  }

  .StatusBar__badge:focus-visible {
    outline: 2px solid var(--focus-ring);
    outline-offset: 1px;
  }

  .StatusBar__badge--conflict {
    color: var(--destructive);
    background-color: color-mix(in oklch, var(--destructive) 12%, transparent);
  }

  .StatusBar__badge--conflict:hover {
    background-color: color-mix(in oklch, var(--destructive) 20%, transparent);
  }

  .StatusBar--compact .StatusBar__words-label,
  .StatusBar--compact .StatusBar__item--saved,
  .StatusBar--compact .StatusBar__vault-action > span {
    display: none;
  }

  :global(.StatusBar__item svg),
  :global(.StatusBar__action svg),
  :global(.StatusBar__mode-toggle svg),
  :global(.StatusBar__badge svg),
  :global(.StatusBar__vault-action svg) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  :global(.StatusBar__spinner) {
    animation: spin 1s linear infinite;
  }

  @keyframes spin {
    from {
      transform: rotate(0deg);
    }
    to {
      transform: rotate(360deg);
    }
  }

  /* ----- StatusBar shape contract ----- */
  :global([data-statusbar-shape="transparent"]) .StatusBar {
    background: transparent;
    color: var(--foreground-secondary);
    box-shadow: inset 0 1px 0 var(--border-subtle);
  }

  :global([data-statusbar-shape="segments"]) .StatusBar {
    gap: 0;
    padding: 0;
  }

  :global([data-statusbar-shape="segments"]) .StatusBar__section {
    gap: 0;
  }

  :global([data-statusbar-shape="segments"]) .StatusBar__separator {
    display: none;
  }

  :global([data-statusbar-shape="segments"]) .StatusBar__item,
  :global([data-statusbar-shape="segments"]) .StatusBar__vault-action,
  :global([data-statusbar-shape="segments"]) .StatusBar__action,
  :global([data-statusbar-shape="segments"]) .StatusBar__mode-toggle {
    padding-inline: var(--statusbar-segment-pad);
    height: 100%;
    border-left: 1px solid var(--statusbar-divider);
    display: inline-flex;
    align-items: center;
  }
</style>
