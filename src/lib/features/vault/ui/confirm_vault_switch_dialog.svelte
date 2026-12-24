<script lang="ts">
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";
  import { describe_unsaved_files } from "$lib/features/vault/domain/unsaved_files";

  interface Props {
    open: boolean;
    is_switching: boolean;
    unsaved_titles: string[];
    error?: string | null;
    on_save_and_switch: () => void;
    on_discard_and_switch: () => void;
    on_cancel: () => void;
  }

  let {
    open,
    is_switching,
    unsaved_titles,
    error = null,
    on_save_and_switch,
    on_discard_and_switch,
    on_cancel,
  }: Props = $props();
</script>

<ConfirmDialog
  {open}
  title="Unsaved Changes"
  busy={is_switching}
  actions={[
    {
      label: "Don't Save",
      variant: "destructive",
      on_select: on_discard_and_switch,
    },
    {
      label: "Save & Switch",
      busy_label: "Saving...",
      on_select: on_save_and_switch,
    },
  ]}
  {on_cancel}
>
  {#snippet description()}
    {describe_unsaved_files(unsaved_titles)} Do you want to save before switching
    vaults?
  {/snippet}
  {#if error}
    <p class="text-sm text-destructive">{error}</p>
  {/if}
</ConfirmDialog>
