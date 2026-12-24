<script lang="ts">
  import { submit_keydown } from "$lib/shared/utils/keyboard";
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import { Button } from "$lib/components/ui/button";
  import FolderSuggestInput from "$lib/components/ui/folder_suggest_input.svelte";
  import { move_target_error } from "$lib/features/folder/domain/filetree";
  import type { MoveItem } from "$lib/shared/types/filetree";
  import {
    is_path_same_or_descendant,
    note_name_from_path,
  } from "$lib/shared/utils/path";
  import { is_linked_note_path } from "$lib/shared/types/note";

  type Props = {
    open: boolean;
    items: MoveItem[];
    target_folder: string;
    folder_paths: string[];
    on_update_target: (folder: string) => void;
    on_confirm: () => void;
    on_cancel: () => void;
  };

  let {
    open,
    items,
    target_folder,
    folder_paths,
    on_update_target,
    on_confirm,
    on_cancel,
  }: Props = $props();

  const title = $derived(
    items.length === 1
      ? `Move ${note_name_from_path(items[0]?.path ?? "")}`
      : `Move ${String(items.length)} items`,
  );
  const target_paths = $derived(
    folder_paths.filter(
      (path) =>
        !is_linked_note_path(path) &&
        !items.some(
          (item) =>
            item.is_folder && is_path_same_or_descendant(path, item.path),
        ),
    ),
  );
  const error = $derived(move_target_error(items, target_folder, folder_paths));
</script>

<Dialog.Root
  {open}
  onOpenChange={(value: boolean) => {
    if (!value) on_cancel();
  }}
>
  <Dialog.Content
    class="sm:max-w-md"
    onkeydown={submit_keydown(on_confirm, () => error === null)}
  >
    <Dialog.Header>
      <Dialog.Title>{title}</Dialog.Title>
      <Dialog.Description>
        Links to the moved notes stay correct.
      </Dialog.Description>
    </Dialog.Header>

    <div class="space-y-4">
      {#if items.length > 1}
        <ul
          class="max-h-40 overflow-y-auto rounded-md border border-border p-2 text-sm"
          aria-label="Items to move"
        >
          {#each items as item (item.path)}
            <li class="truncate">{item.path}</li>
          {/each}
        </ul>
      {/if}
      <div>
        <span class="text-sm text-muted-foreground">Folder</span>
        <FolderSuggestInput
          value={target_folder}
          folder_paths={target_paths}
          on_change={on_update_target}
          on_type={on_update_target}
          placeholder="(vault root)"
        />
      </div>
      {#if error}
        <p class="text-sm text-muted-foreground" role="status">{error}</p>
      {/if}
    </div>

    <Dialog.Footer>
      <Button variant="outline" onclick={on_cancel}>Cancel</Button>
      <Button onclick={on_confirm} disabled={error !== null}>Move</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
