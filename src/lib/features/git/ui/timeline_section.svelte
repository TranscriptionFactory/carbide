<script lang="ts">
  import { Bookmark, GitCommitHorizontal } from "@lucide/svelte";
  import CollapsibleSection from "$lib/components/ui/collapsible_section.svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app";
  import { CHECKPOINT_PREFIX } from "$lib/features/git/types/git";
  import { format_relative_time } from "$lib/shared/utils/relative_time";

  const { stores, action_registry } = use_app_context();

  const note_path = $derived(stores.editor.open_note?.meta.path ?? null);
  const commits = $derived(
    note_path !== null && stores.git.timeline_note_path === note_path
      ? stores.git.timeline
      : [],
  );
  const is_loading = $derived(
    stores.git.is_loading_timeline && commits.length === 0,
  );
  function open_at(hash: string, short_hash: string) {
    void action_registry.execute(ACTION_IDS.git_open_history_at_commit, {
      hash,
      short_hash,
    });
  }
</script>

{#if stores.git.enabled}
  <CollapsibleSection
    title="Timeline"
    open={stores.ui.explorer_timeline_expanded}
    on_toggle={() =>
      (stores.ui.explorer_timeline_expanded =
        !stores.ui.explorer_timeline_expanded)}
  >
    {#if note_path === null}
      <p class="px-3 py-2 text-xs text-muted-foreground">No note selected</p>
    {:else if is_loading}
      <p class="px-3 py-2 text-xs text-muted-foreground">Loading history…</p>
    {:else if commits.length === 0}
      <p class="px-3 py-2 text-xs text-muted-foreground">
        No history for this note
      </p>
    {:else}
      <ul class="max-h-48 overflow-y-auto" aria-label="Timeline">
        {#each commits as commit (commit.hash)}
          {@const checkpoint = commit.message.startsWith(CHECKPOINT_PREFIX)}
          <li>
            <button
              type="button"
              class="flex w-full items-center gap-1.5 px-2 py-1 text-start text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground focus-visible:outline-2 focus-visible:outline-sidebar-ring"
              data-testid="timeline-entry"
              data-checkpoint={checkpoint}
              onclick={() => open_at(commit.hash, commit.short_hash)}
            >
              {#if checkpoint}
                <Bookmark class="size-3 shrink-0" aria-label="Checkpoint" />
              {:else}
                <GitCommitHorizontal class="size-3 shrink-0" />
              {/if}
              <span class="min-w-0 flex-1 truncate">{commit.message}</span>
              <span class="shrink-0"
                >{format_relative_time(commit.timestamp_ms, Date.now())}</span
              >
            </button>
          </li>
        {/each}
      </ul>
    {/if}
  </CollapsibleSection>
{/if}
