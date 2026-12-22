<script lang="ts">
  let { on_reveal_vault }: { on_reveal_vault: (path: string) => void } =
    $props();
</script>

<button
  type="button"
  data-testid="reveal-vault"
  onclick={() => on_reveal_vault("/vaults/other")}>Reveal</button
>
