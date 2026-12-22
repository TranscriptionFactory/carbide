<script lang="ts">
  type PathCallback = ((path: string) => void) | undefined;
  let {
    on_reveal_in_finder,
    on_open_in_default_app,
  }: {
    on_reveal_in_finder?: PathCallback;
    on_open_in_default_app?: PathCallback;
  } = $props();
</script>

<button
  type="button"
  data-testid="reveal-vault-file"
  onclick={() => on_reveal_in_finder?.("docs/a.md")}>Vault file</button
>
<button
  type="button"
  data-testid="reveal-linked-file"
  onclick={() => on_reveal_in_finder?.("/external/b.pdf")}>Linked file</button
>
{#if on_open_in_default_app}
  <span data-testid="default-app-item"></span>
{/if}
