<script lang="ts">
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";

  interface Props {
    open: boolean;
    is_switching: boolean;
    unsaved_note_label?: string | null;
    error?: string | null;
    on_save_and_switch: () => void;
    on_discard_and_switch: () => void;
    on_cancel: () => void;
  }

  let {
    open,
    is_switching,
    unsaved_note_label = null,
    error = null,
    on_save_and_switch,
    on_discard_and_switch,
    on_cancel,
  }: Props = $props();

  const note_display = $derived(
    unsaved_note_label ? `"${unsaved_note_label}"` : "the current note",
  );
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
    {note_display} has unsaved changes. Do you want to save before switching vaults?
  {/snippet}
  {#if error}
    <p class="text-sm text-destructive">{error}</p>
  {/if}
</ConfirmDialog>
