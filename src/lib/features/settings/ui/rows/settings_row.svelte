<script lang="ts">
  import type { Snippet } from "svelte";
  import ScopeBadge from "$lib/features/settings/ui/rows/scope_badge.svelte";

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
  class="SettingsView__row"
  class:SettingsView__row--top-aligned={layout === "top_aligned"}
  class:SettingsView__row--column={layout === "column"}
>
  <div class="SettingsView__label-group">
    <span class="SettingsView__label">
      {label}
      {#if vault_scoped}
        <ScopeBadge />
      {/if}
    </span>
    <span class="SettingsView__description">{@render description()}</span>
  </div>
  {@render children?.()}
</div>
