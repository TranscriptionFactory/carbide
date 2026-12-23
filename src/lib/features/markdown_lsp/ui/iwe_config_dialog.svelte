<script lang="ts">
  import ConfirmDialog from "$lib/components/ui/confirm_dialog.svelte";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { ACTION_IDS } from "$lib/app/action_registry/action_ids";

  const { stores, action_registry } = use_app_context();
  const review = $derived(stores.markdown_lsp.iwe_config_review);
</script>

<ConfirmDialog
  open={review !== null}
  title="Start IWE with This Config?"
  class="max-w-xl"
  initial_focus="cancel"
  actions={[
    {
      label: "Start IWE",
      on_select: () =>
        void action_registry.execute(ACTION_IDS.iwe_approve_config),
    },
  ]}
  on_cancel={() => void action_registry.execute(ACTION_IDS.iwe_decline_config)}
>
  {#snippet description()}
    The IWE config of this vault has commands that Carbide did not write. A
    command can name any program on this computer. Start IWE only if you know
    these commands. Carbide asks again when the config changes.
  {/snippet}
  {#if review}
    <div class="flex min-w-0 flex-col gap-3 text-sm">
      <code class="text-xs text-muted-foreground break-all"
        >{review.config_path}</code
      >
      <section class="flex min-w-0 flex-col gap-1">
        <h3 class="font-medium">Commands that Carbide did not write</h3>
        <pre
          class="max-h-40 overflow-auto rounded-md border bg-muted p-2 text-xs whitespace-pre-wrap break-all">{review.unknown_commands.join(
            "\n\n",
          )}</pre>
      </section>
      <section class="flex min-w-0 flex-col gap-1">
        <h3 class="font-medium">Full config</h3>
        <pre
          class="max-h-40 overflow-auto rounded-md border bg-muted p-2 text-xs whitespace-pre-wrap break-all">{review.content}</pre>
      </section>
    </div>
  {/if}
</ConfirmDialog>
