<script lang="ts">
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import ChangeCard from "./change_card.svelte";
  import CheckpointHistory from "./checkpoint_history.svelte";
  import ConflictCard from "./conflict_card.svelte";
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";
  import { Button } from "$lib/components/ui/button";
  import type { GitConflictVersion } from "$lib/features/git/types/git";
  import CommitComposer from "./commit_composer.svelte";
  import CollapsibleSection from "$lib/components/ui/collapsible_section.svelte";
  import { GitBranch, ArrowDown, ArrowUp } from "@lucide/svelte";
  import { onMount } from "svelte";

  const { stores, action_registry } = use_app_context();

  let staged_open = $state(true);
  let changes_open = $state(true);
  let history_open = $state(false);
  let conflicts_open = $state(true);
  let confirm_cancel_open = $state(false);

  const staged_files = $derived(stores.git.staged_files);
  const unstaged_files = $derived(stores.git.unstaged_files);
  const changed_files = $derived(stores.git.changed_files);

  const conflicted_files = $derived(stores.git.conflicted_files);
  const pull_in_progress = $derived(stores.git.pull_in_progress !== null);
  const needs_resolution = $derived(stores.git.needs_resolution);
  const can_stage = $derived(unstaged_files.length > 0 && !needs_resolution);
  const is_resolving = $derived(
    stores.op.is_pending("git.resolve_conflict") ||
      stores.op.is_pending("git.finish_pull") ||
      stores.op.is_pending("git.cancel_pull"),
  );
  const notice = $derived.by(() => {
    const count = conflicted_files.length;
    const files = count === 1 ? "1 file" : `${String(count)} files`;
    if (!pull_in_progress) {
      return `${files} with conflicts. Open each file, remove the conflict markers, then mark it as resolved.`;
    }
    if (count === 0) {
      return "All conflicts are resolved. Finish the pull to keep the result.";
    }
    return `This pull is not finished. ${files} changed both here and on the remote. Choose a version for each file.`;
  });

  const stats = $derived.by(() => {
    let additions = 0;
    let deletions = 0;
    for (const f of changed_files) {
      if (f.status === "added" || f.status === "untracked") additions++;
      else if (f.status === "deleted") deletions++;
    }
    return { additions, deletions };
  });

  let history_loaded = false;

  $effect(() => {
    void stores.vault.active_vault_id;
    history_open = false;
    history_loaded = false;
    confirm_cancel_open = false;
  });

  function toggle_stage(path: string) {
    void action_registry.execute(ACTION_IDS.git_toggle_stage, path);
  }

  function view_diff(path: string) {
    void action_registry.execute(ACTION_IDS.git_open_diff, {
      file_path: path,
    });
  }

  function stage_all() {
    void action_registry.execute(ACTION_IDS.git_stage_all);
  }

  function request_discard(path: string) {
    void action_registry.execute(ACTION_IDS.git_request_discard, {
      file_path: path,
    });
  }

  function request_discard_all() {
    void action_registry.execute(ACTION_IDS.git_request_discard_all);
  }

  function unstage_all() {
    void action_registry.execute(ACTION_IDS.git_unstage_all);
  }

  function handle_commit(message: string) {
    void action_registry.execute(ACTION_IDS.git_commit_staged, { message });
  }

  function open_conflict(path: string) {
    void action_registry.execute(ACTION_IDS.git_open_conflict, {
      file_path: path,
    });
  }

  function resolve_conflict(path: string, version: GitConflictVersion) {
    void action_registry.execute(ACTION_IDS.git_resolve_conflict, {
      file_path: path,
      version,
    });
  }

  function mark_resolved(path: string) {
    void action_registry.execute(ACTION_IDS.git_mark_resolved, {
      file_path: path,
    });
  }

  function finish_pull() {
    void action_registry.execute(ACTION_IDS.git_finish_pull);
  }

  function cancel_pull() {
    confirm_cancel_open = false;
    void action_registry.execute(ACTION_IDS.git_cancel_pull);
  }

  function load_more_history() {
    void action_registry.execute(ACTION_IDS.git_load_more_history);
  }

  function open_history() {
    history_open = !history_open;
    if (history_open && !history_loaded) {
      history_loaded = true;
      void action_registry.execute(ACTION_IDS.git_open_history);
    }
  }

  onMount(() => {
    void action_registry.execute(ACTION_IDS.git_refresh_status);
  });
</script>

<div class="SourceControlPanel">
  <div class="SourceControlPanel__header">
    <div class="SourceControlPanel__branch">
      <GitBranch class="SourceControlPanel__branch-icon" />
      <span class="SourceControlPanel__branch-name">{stores.git.branch}</span>
    </div>
    {#if stores.git.has_remote}
      <div class="SourceControlPanel__sync-badges">
        {#if stores.git.behind > 0}
          <span class="SourceControlPanel__badge">
            <ArrowDown class="SourceControlPanel__badge-icon" />
            {stores.git.behind}
          </span>
        {/if}
        {#if stores.git.ahead > 0}
          <span class="SourceControlPanel__badge">
            <ArrowUp class="SourceControlPanel__badge-icon" />
            {stores.git.ahead}
          </span>
        {/if}
      </div>
      <div class="SourceControlPanel__sync-actions">
        <button
          type="button"
          class="SourceControlPanel__sync-btn"
          disabled={!stores.git.can_pull_and_push}
          onclick={() => action_registry.execute(ACTION_IDS.git_pull)}
          aria-label="Pull"
        >
          <ArrowDown class="SourceControlPanel__sync-btn-icon" />
        </button>
        <button
          type="button"
          class="SourceControlPanel__sync-btn"
          disabled={!stores.git.can_pull_and_push}
          onclick={() => action_registry.execute(ACTION_IDS.git_push)}
          aria-label="Push"
        >
          <ArrowUp class="SourceControlPanel__sync-btn-icon" />
        </button>
      </div>
    {/if}
  </div>

  {#if stores.git.sync_status === "error" && stores.git.error}
    <p class="px-3 py-2 text-xs break-words text-destructive" role="alert">
      {stores.git.error}
    </p>
  {/if}

  <div class="SourceControlPanel__stats">
    <span class="SourceControlPanel__stat">
      {changed_files.length} file{changed_files.length !== 1 ? "s" : ""}
    </span>
    <span class="SourceControlPanel__stat">
      {staged_files.length} staged
    </span>
    {#if stats.additions > 0}
      <span class="SourceControlPanel__stat SourceControlPanel__stat--add">
        +{stats.additions}
      </span>
    {/if}
    {#if stats.deletions > 0}
      <span class="SourceControlPanel__stat SourceControlPanel__stat--del">
        −{stats.deletions}
      </span>
    {/if}
  </div>

  {#if needs_resolution}
    <div class="SourceControlPanel__notice" role="status">
      <p>{notice}</p>
      {#if pull_in_progress}
        <div class="SourceControlPanel__notice-actions">
          <Button
            size="sm"
            disabled={conflicted_files.length > 0 || is_resolving}
            onclick={finish_pull}
          >
            Finish pull
          </Button>
          <Button
            size="sm"
            variant="outline"
            disabled={is_resolving}
            onclick={() => (confirm_cancel_open = true)}
          >
            Cancel this pull
          </Button>
        </div>
      {/if}
    </div>
  {/if}

  <div class="SourceControlPanel__scroll">
    {#if conflicted_files.length > 0}
      <CollapsibleSection
        title="Conflicts"
        count={conflicted_files.length}
        open={conflicts_open}
        on_toggle={() => (conflicts_open = !conflicts_open)}
      >
        <div class="SourceControlPanel__file-list">
          {#each conflicted_files as file (file.path)}
            <ConflictCard
              path={file.path}
              can_choose_version={pull_in_progress}
              disabled={is_resolving}
              on_keep={resolve_conflict}
              on_open={open_conflict}
              on_mark_resolved={mark_resolved}
            />
          {/each}
        </div>
      </CollapsibleSection>
    {/if}

    {#if staged_files.length > 0}
      <CollapsibleSection
        title="Staged"
        count={staged_files.length}
        open={staged_open}
        action_label={needs_resolution ? undefined : "Unstage All"}
        on_toggle={() => (staged_open = !staged_open)}
        on_action={unstage_all}
      >
        <div class="SourceControlPanel__file-list">
          {#each staged_files as file (file.path)}
            <ChangeCard
              {file}
              is_staged={true}
              read_only={needs_resolution}
              on_toggle_stage={toggle_stage}
              on_view_diff={view_diff}
              on_discard={request_discard}
            />
          {/each}
        </div>
      </CollapsibleSection>
    {/if}

    <CollapsibleSection
      title="Changes"
      count={unstaged_files.length}
      open={changes_open}
      action_label={can_stage ? "Stage All" : undefined}
      destructive_action_label={can_stage ? "Discard All" : undefined}
      on_toggle={() => (changes_open = !changes_open)}
      on_action={can_stage ? stage_all : undefined}
      on_destructive_action={can_stage ? request_discard_all : undefined}
    >
      <div class="SourceControlPanel__file-list">
        {#each unstaged_files as file (file.path)}
          <ChangeCard
            {file}
            is_staged={false}
            read_only={needs_resolution}
            on_toggle_stage={toggle_stage}
            on_view_diff={view_diff}
            on_discard={request_discard}
          />
        {/each}
        {#if unstaged_files.length === 0}
          <div class="SourceControlPanel__empty">No unstaged changes</div>
        {/if}
      </div>
    </CollapsibleSection>

    <CollapsibleSection
      title="Checkpoints"
      open={history_open}
      on_toggle={open_history}
    >
      <CheckpointHistory
        commits={stores.git.history}
        has_more={stores.git.has_more_history}
        is_loading_more={stores.git.is_loading_more_history}
        on_load_more={load_more_history}
      />
    </CollapsibleSection>
  </div>

  {#if !needs_resolution}
    <CommitComposer
      staged_count={staged_files.length}
      on_commit={handle_commit}
    />
  {/if}
</div>

<ConfirmDialog
  open={confirm_cancel_open}
  title="Cancel This Pull"
  actions={[
    {
      label: "Cancel pull",
      variant: "destructive",
      on_select: cancel_pull,
    },
  ]}
  on_cancel={() => (confirm_cancel_open = false)}
>
  {#snippet description()}
    Your choices and edits to the conflicted files will be lost. Your commits
    stay.
  {/snippet}
</ConfirmDialog>

<style>
  .SourceControlPanel {
    display: flex;
    flex-direction: column;
    height: 100%;
    overflow: hidden;
  }

  .SourceControlPanel__header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    padding: var(--space-2) var(--space-3);
    border-block-end: 1px solid var(--border);
  }

  .SourceControlPanel__branch {
    display: flex;
    align-items: center;
    gap: var(--space-1);
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--foreground);
  }

  :global(.SourceControlPanel__branch-icon) {
    width: 14px;
    height: 14px;
    opacity: 0.7;
  }

  .SourceControlPanel__branch-name {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .SourceControlPanel__sync-badges {
    display: flex;
    align-items: center;
    gap: var(--space-1);
  }

  .SourceControlPanel__badge {
    display: flex;
    align-items: center;
    gap: 2px;
    font-size: var(--text-2xs);
    font-family: var(--font-mono);
    color: var(--muted-foreground);
  }

  :global(.SourceControlPanel__badge-icon) {
    width: 10px;
    height: 10px;
  }

  .SourceControlPanel__sync-actions {
    display: flex;
    align-items: center;
    gap: 2px;
  }

  .SourceControlPanel__sync-btn {
    display: flex;
    align-items: center;
    justify-content: center;
    padding: var(--space-0-5);
    border-radius: var(--radius-sm);
    color: var(--foreground);
    opacity: 0.6;
    transition:
      opacity var(--duration-fast) var(--ease-default),
      background-color var(--duration-fast) var(--ease-default);
  }

  .SourceControlPanel__sync-btn:hover:not(:disabled) {
    opacity: 1;
    background-color: var(--accent);
  }

  .SourceControlPanel__sync-btn:disabled {
    opacity: 0.3;
    cursor: not-allowed;
  }

  :global(.SourceControlPanel__sync-btn-icon) {
    width: var(--size-icon-xs);
    height: var(--size-icon-xs);
  }

  .SourceControlPanel__stats {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    padding: var(--space-1) var(--space-3);
    font-size: var(--text-2xs);
    color: var(--muted-foreground);
    border-block-end: 1px solid var(--border);
  }

  .SourceControlPanel__stat--add {
    color: var(--indicator-clean);
  }

  .SourceControlPanel__stat--del {
    color: var(--destructive);
  }

  .SourceControlPanel__notice {
    display: flex;
    flex-direction: column;
    gap: var(--space-2);
    padding: var(--space-2) var(--space-3);
    font-size: var(--text-xs);
    color: var(--foreground);
    background-color: var(--muted);
    border-block-end: 1px solid var(--border);
  }

  .SourceControlPanel__notice-actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-2);
  }

  .SourceControlPanel__scroll {
    flex: 1;
    overflow-y: auto;
    min-height: 0;
  }

  .SourceControlPanel__file-list {
    display: flex;
    flex-direction: column;
  }

  .SourceControlPanel__empty {
    padding: var(--space-3);
    text-align: center;
    font-size: var(--text-xs);
    color: var(--muted-foreground);
  }
</style>
