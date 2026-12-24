<script lang="ts">
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";
  import type { VaultLinkQuestion } from "$lib/features/vault/types/vault_link_question";

  interface Props {
    question: VaultLinkQuestion | null;
    on_open: () => void;
    on_cancel: () => void;
  }

  let { question, on_open, on_cancel }: Props = $props();
</script>

<ConfirmDialog
  open={question !== null}
  title="This vault keeps its Carbide data in a different place"
  actions={[{ label: "Open vault", on_select: on_open }]}
  initial_focus="cancel"
  {on_cancel}
>
  {#snippet description()}
    The vault {question?.vault_path} has links that lead out of it. If you open it,
    Carbide will read and write in the places below. Continue only if you made {question
      ?.links.length === 1
      ? "this link"
      : "these links"}.
  {/snippet}
  <ul class="max-h-60 space-y-2 overflow-y-auto text-sm">
    {#each question?.links ?? [] as link (link.path)}
      <li>
        <span class="text-muted-foreground">{link.path} leads to</span>
        <code class="block break-all">{link.target}</code>
      </li>
    {/each}
  </ul>
</ConfirmDialog>
