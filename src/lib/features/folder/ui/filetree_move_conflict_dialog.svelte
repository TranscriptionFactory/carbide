<script lang="ts">
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";

  type ConflictItem = {
    path: string;
    new_path: string;
    error: string;
  };

  type Props = {
    open: boolean;
    target_folder: string;
    conflicts: ConflictItem[];
    on_replace: () => void;
    on_keep_both: () => void;
    on_skip: () => void;
    on_cancel: () => void;
  };

  let {
    open,
    target_folder,
    conflicts,
    on_replace,
    on_keep_both,
    on_skip,
    on_cancel,
  }: Props = $props();

  const destination_label = $derived(target_folder || "vault root");
</script>

<ConfirmDialog
  {open}
  title="Items already exist"
  class="max-w-lg"
  actions={[
    { label: "Skip conflicts", variant: "secondary", on_select: on_skip },
    { label: "Keep both", variant: "secondary", on_select: on_keep_both },
    { label: "Replace", variant: "destructive", on_select: on_replace },
  ]}
  {on_cancel}
>
  {#snippet description()}
    {conflicts.length} item(s) already exist in {destination_label}. Replace
    moves the existing items to the trash. Keep both adds a number to the names
    of the moved items.
  {/snippet}
  <div class="max-h-64 overflow-y-auto rounded-md border border-border p-2">
    {#each conflicts as conflict (conflict.path)}
      <div class="mb-2 rounded-md bg-muted/50 p-2 last:mb-0">
        <div class="truncate text-sm font-medium">{conflict.path}</div>
        <div class="truncate text-xs text-muted-foreground">
          -> {conflict.new_path}
        </div>
      </div>
    {/each}
  </div>
</ConfirmDialog>
