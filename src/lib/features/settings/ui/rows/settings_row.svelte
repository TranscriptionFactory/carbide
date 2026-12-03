<script lang="ts">
  import type { Snippet } from "svelte";

  type Props = {
    label: string;
    vault_scoped?: boolean;
    layout?: "inline" | "top_aligned" | "column";
    description: Snippet;
    children?: Snippet;
  };

  let {
    label,
    vault_scoped = false,
    layout = "inline",
    description,
    children,
  }: Props = $props();
</script>

<div
  class="SettingsDialog__row"
  class:SettingsDialog__row--top-aligned={layout === "top_aligned"}
  class:SettingsDialog__row--column={layout === "column"}
>
  <div class="SettingsDialog__label-group">
    <span class="SettingsDialog__label">
      {label}
      {#if vault_scoped}
        <span class="SettingsDialog__scope" title="Saved with this vault only"
          >Vault</span
        >
      {/if}
    </span>
    <span class="SettingsDialog__description">{@render description()}</span>
  </div>
  {@render children?.()}
</div>
