<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import type { GitConflictVersion } from "$lib/features/git/types/git";
  import {
    note_name_from_path,
    parent_folder_path,
  } from "$lib/shared/utils/path";

  type Props = {
    path: string;
    can_choose_version: boolean;
    disabled: boolean;
    on_keep: (path: string, version: GitConflictVersion) => void;
    on_open: (path: string) => void;
    on_mark_resolved: (path: string) => void;
  };

  let {
    path,
    can_choose_version,
    disabled,
    on_keep,
    on_open,
    on_mark_resolved,
  }: Props = $props();

  const folder = $derived(parent_folder_path(path));
</script>

<div class="ConflictCard" role="group" aria-label="Conflict in {path}">
  <div class="ConflictCard__title" title={path}>
    <span class="ConflictCard__name">{note_name_from_path(path)}</span>
    {#if folder}
      <span class="ConflictCard__folder">{folder}</span>
    {/if}
  </div>
  <div class="ConflictCard__actions">
    {#if can_choose_version}
      <Button
        size="sm"
        variant="outline"
        {disabled}
        title="Keep the version on this computer"
        onclick={() => on_keep(path, "mine")}
      >
        Keep mine
      </Button>
      <Button
        size="sm"
        variant="outline"
        {disabled}
        title="Keep the version from the remote"
        onclick={() => on_keep(path, "theirs")}
      >
        Keep theirs
      </Button>
    {/if}
    <Button size="sm" variant="ghost" onclick={() => on_open(path)}>
      Open
    </Button>
    <Button
      size="sm"
      variant="ghost"
      {disabled}
      title="Keep the file as you edited it"
      onclick={() => on_mark_resolved(path)}
    >
      Mark resolved
    </Button>
  </div>
</div>

<style>
  .ConflictCard {
    display: flex;
    flex-direction: column;
    gap: var(--space-1);
    padding: var(--space-1-5) var(--space-3);
    font-size: var(--text-xs);
    color: var(--foreground);
  }

  .ConflictCard__title {
    display: flex;
    gap: var(--space-1-5);
    min-width: 0;
  }

  .ConflictCard__name,
  .ConflictCard__folder {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }

  .ConflictCard__folder {
    color: var(--muted-foreground);
    font-size: var(--text-2xs);
  }

  .ConflictCard__actions {
    display: flex;
    flex-wrap: wrap;
    gap: var(--space-1);
  }
</style>
