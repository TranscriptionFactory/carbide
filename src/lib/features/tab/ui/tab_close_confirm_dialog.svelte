<script lang="ts">
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";

  interface Props {
    open: boolean;
    tab_title: string;
    remaining_count: number;
    apply_to_all: boolean;
    has_conflict: boolean;
    on_save: () => void;
    on_discard: () => void;
    on_overwrite: () => void;
    on_cancel: () => void;
    on_toggle_apply_to_all: (checked: boolean) => void;
  }

  let {
    open,
    tab_title,
    remaining_count,
    apply_to_all,
    has_conflict,
    on_save,
    on_discard,
    on_overwrite,
    on_cancel,
    on_toggle_apply_to_all,
  }: Props = $props();

  const display_name = $derived(tab_title ? `"${tab_title}"` : "this tab");
</script>

<ConfirmDialog
  {open}
  title={has_conflict ? "Changed on Disk" : "Unsaved Changes"}
  initial_focus={has_conflict ? "cancel" : "primary"}
  actions={has_conflict
    ? [
        {
          label: "Discard my changes",
          variant: "destructive",
          on_select: on_discard,
        },
        { label: "Overwrite disk", on_select: on_overwrite },
      ]
    : [
        { label: "Don't Save", variant: "destructive", on_select: on_discard },
        { label: "Save", on_select: on_save },
      ]}
  {on_cancel}
>
  {#snippet description()}
    {#if has_conflict}
      {display_name} changed on disk after you last edited it, so saving would overwrite
      those changes. Choose which version to keep.
    {:else}
      {display_name} has unsaved changes. Do you want to save before closing?
    {/if}
  {/snippet}
  {#if remaining_count > 0 && !has_conflict}
    <label class="TabCloseConfirmDialog__apply-all">
      <input
        type="checkbox"
        checked={apply_to_all}
        onchange={(e: Event & { currentTarget: HTMLInputElement }) => {
          on_toggle_apply_to_all(e.currentTarget.checked);
        }}
      />
      <span
        >Apply to remaining {remaining_count} tab{remaining_count > 1
          ? "s"
          : ""}</span
      >
    </label>
  {/if}
</ConfirmDialog>

<style>
  .TabCloseConfirmDialog__apply-all {
    display: flex;
    align-items: center;
    gap: var(--space-2);
    font-size: var(--text-sm);
    color: var(--muted-foreground);
    cursor: pointer;
    padding: var(--space-1) 0;
    user-select: none;
  }

  .TabCloseConfirmDialog__apply-all input[type="checkbox"] {
    width: 1rem;
    height: 1rem;
    accent-color: var(--primary);
    cursor: pointer;
  }
</style>
