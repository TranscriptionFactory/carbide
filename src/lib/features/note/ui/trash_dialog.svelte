<script lang="ts">
  import ChevronRight from "@lucide/svelte/icons/chevron-right";
  import FileText from "@lucide/svelte/icons/file-text";
  import Folder from "@lucide/svelte/icons/folder";
  import Trash2 from "@lucide/svelte/icons/trash-2";
  import { SvelteSet } from "svelte/reactivity";
  import { Button } from "$lib/components/ui/button";
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import EmptyMessage from "$lib/components/ui/empty_message.svelte";
  import {
    days_left_label,
    group_trash,
  } from "$lib/features/note/domain/trash_groups";
  import type { TrashListEntry } from "$lib/features/note/types/trash";
  import {
    note_name_from_path,
    parent_folder_path,
  } from "$lib/shared/utils/path";
  import { format_relative_time } from "$lib/shared/utils/relative_time";

  type Props = {
    open: boolean;
    entries: TrashListEntry[];
    pending_delete: { trash_ids: string[]; label: string } | null;
    is_loading: boolean;
    is_restoring: boolean;
    is_deleting: boolean;
    error: string | null;
    on_restore: (trash_id: string) => void;
    on_request_delete: (trash_ids: string[], label: string) => void;
    on_confirm_delete: () => void;
    on_cancel_delete: () => void;
    on_close: () => void;
  };

  let {
    open,
    entries,
    pending_delete,
    is_loading,
    is_restoring,
    is_deleting,
    error,
    on_restore,
    on_request_delete,
    on_confirm_delete,
    on_cancel_delete,
    on_close,
  }: Props = $props();

  const groups = $derived(group_trash(entries));
  const is_busy = $derived(is_loading || is_restoring || is_deleting);
  const now_ms = $derived.by(() => {
    void entries;
    return Date.now();
  });
  const expanded_paths = new SvelteSet<string>();

  function toggle_copies(path: string) {
    if (!expanded_paths.delete(path)) expanded_paths.add(path);
  }

  function age(entry: TrashListEntry): string {
    return `${format_relative_time(entry.deleted_at_ms, now_ms)} · ${days_left_label(entry.expires_at_ms, now_ms)}`;
  }

  function exact_time(entry: TrashListEntry): string {
    return new Date(entry.deleted_at_ms).toLocaleString();
  }
</script>

{#snippet row_actions(
  entry: TrashListEntry,
  restore_label: string,
  label: string,
)}
  <Button
    variant="outline"
    size="sm"
    disabled={is_busy}
    aria-label={`${restore_label}: ${label}`}
    onclick={() => on_restore(entry.trash_id)}
  >
    {restore_label}
  </Button>
  <Button
    variant="ghost"
    size="icon-sm"
    disabled={is_busy}
    title="Delete for good"
    aria-label={`Delete for good: ${label}`}
    onclick={() => on_request_delete([entry.trash_id], label)}
  >
    <Trash2 />
  </Button>
{/snippet}

{#snippet item_name(path: string)}
  <span class="block truncate text-sm font-medium" title={path}>
    {note_name_from_path(path)}
  </span>
{/snippet}

<Dialog.Root
  open={open && pending_delete === null}
  onOpenChange={(value: boolean) => {
    if (!value) on_close();
  }}
>
  <Dialog.Content class="sm:max-w-xl">
    <Dialog.Header>
      <Dialog.Title>Recently Deleted</Dialog.Title>
      <Dialog.Description>
        Items stay here for 7 days. A restore never replaces a present file.
      </Dialog.Description>
    </Dialog.Header>

    {#if error}
      <p class="text-sm text-destructive" role="alert">{error}</p>
    {:else if entries.length === 0}
      <EmptyMessage
        icon={Trash2}
        text={is_loading ? "Loading…" : "The trash is empty"}
      />
    {:else}
      <div class="max-h-96 space-y-4 overflow-y-auto">
        {#if groups.deleted.length > 0}
          <ul aria-label="Deleted items" class="space-y-1">
            {#each groups.deleted as entry (entry.trash_id)}
              <li class="flex items-center gap-2 rounded-md p-2 hover:bg-muted">
                {#if entry.is_dir}
                  <Folder class="size-4 shrink-0 text-muted-foreground" />
                {:else}
                  <FileText class="size-4 shrink-0 text-muted-foreground" />
                {/if}
                <div class="min-w-0 flex-1">
                  {@render item_name(entry.original_path)}
                  <div
                    class="truncate text-xs text-muted-foreground"
                    title={exact_time(entry)}
                  >
                    {parent_folder_path(entry.original_path) || "Vault root"} ·
                    {age(entry)}
                  </div>
                </div>
                {@render row_actions(
                  entry,
                  "Restore",
                  note_name_from_path(entry.original_path),
                )}
              </li>
            {/each}
          </ul>
        {/if}

        {#if groups.copies.length > 0}
          <section aria-labelledby="trash-earlier-versions" class="space-y-1">
            <h3 id="trash-earlier-versions" class="px-2 text-sm font-medium">
              Earlier versions
            </h3>
            <p class="px-2 text-xs text-muted-foreground">
              The text of a note before an agent changed it. The note itself was
              not deleted.
            </p>
            <ul class="space-y-1">
              {#each groups.copies as { path, copies } (path)}
                {@const is_expanded = expanded_paths.has(path)}
                {@const name = note_name_from_path(path)}
                <li>
                  <div
                    class="flex items-center gap-2 rounded-md p-2 hover:bg-muted"
                  >
                    <button
                      type="button"
                      class="flex min-w-0 flex-1 items-center gap-2 text-left"
                      aria-expanded={is_expanded}
                      onclick={() => toggle_copies(path)}
                    >
                      <ChevronRight
                        class="size-4 shrink-0 text-muted-foreground transition-transform {is_expanded
                          ? 'rotate-90'
                          : ''}"
                      />
                      <span class="min-w-0 flex-1">
                        {@render item_name(path)}
                        <span
                          class="block truncate text-xs text-muted-foreground"
                        >
                          {parent_folder_path(path) || "Vault root"} ·
                          {copies.length}
                          {copies.length === 1 ? "version" : "versions"}
                        </span>
                      </span>
                    </button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      disabled={is_busy}
                      title="Delete all versions for good"
                      aria-label={`Delete all versions for good: ${name}`}
                      onclick={() =>
                        on_request_delete(
                          copies.map((copy) => copy.trash_id),
                          `all earlier versions of ${name}`,
                        )}
                    >
                      <Trash2 />
                    </Button>
                  </div>
                  {#if is_expanded}
                    <ul
                      class="space-y-1 pl-6"
                      aria-label={`Versions of ${name}`}
                    >
                      {#each copies as copy (copy.trash_id)}
                        <li class="flex items-center gap-2 px-2 py-1">
                          <span
                            class="min-w-0 flex-1 truncate text-xs text-muted-foreground"
                          >
                            {exact_time(copy)} · {age(copy)}
                          </span>
                          {@render row_actions(
                            copy,
                            "Restore as a new note",
                            `the version of ${name} from ${exact_time(copy)}`,
                          )}
                        </li>
                      {/each}
                    </ul>
                  {/if}
                </li>
              {/each}
            </ul>
          </section>
        {/if}
      </div>
    {/if}
  </Dialog.Content>
</Dialog.Root>

<ConfirmDialog
  open={open && pending_delete !== null}
  title="Delete for good?"
  busy={is_deleting}
  actions={[
    {
      label: "Delete for good",
      busy_label: "Deleting...",
      variant: "destructive",
      on_select: on_confirm_delete,
    },
  ]}
  on_cancel={on_cancel_delete}
>
  {#snippet description()}
    You cannot get {pending_delete?.label} back after this.
  {/snippet}
</ConfirmDialog>
