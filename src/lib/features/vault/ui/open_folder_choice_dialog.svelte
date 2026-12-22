<script lang="ts">
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";

  interface Props {
    folder_path: string | null;
    on_use_as_vault: () => void;
    on_browse: () => void;
    on_cancel: () => void;
  }

  let { folder_path, on_use_as_vault, on_browse, on_cancel }: Props = $props();

  const folder_name = $derived(
    folder_path?.split(/[\\/]/).filter(Boolean).at(-1) ?? folder_path ?? "",
  );
</script>

<ConfirmDialog
  open={folder_path !== null}
  title="Use this folder as a vault?"
  actions={[
    { label: "Just browse", variant: "outline", on_select: on_browse },
    { label: "Use as a vault", on_select: on_use_as_vault },
  ]}
  {on_cancel}
>
  {#snippet description()}
    A vault gives “{folder_name}” search, Git, and saved tabs. Carbide keeps its
    settings in a .carbide folder there. Browse mode opens the files without
    these features.
  {/snippet}
</ConfirmDialog>
