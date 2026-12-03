<script lang="ts">
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";

  interface Props {
    open: boolean;
    is_switching: boolean;
    target_vault_name: string;
    on_confirm: () => void;
    on_cancel: () => void;
  }

  let { open, is_switching, target_vault_name, on_confirm, on_cancel }: Props =
    $props();
</script>

<ConfirmDialog
  {open}
  title="Switch Vault"
  busy={is_switching}
  actions={[
    {
      label: "Switch Vault",
      busy_label: "Switching...",
      on_select: on_confirm,
    },
  ]}
  {on_cancel}
>
  {#snippet description()}
    Switch to <span class="font-medium">{target_vault_name}</span> to open this note?
  {/snippet}
</ConfirmDialog>
