<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";
  import SettingsRow from "$lib/features/settings/ui/rows/settings_row.svelte";
  import type { LspProviderConfigStatus } from "$lib/features/markdown_lsp";
  import type { SettingEntry } from "$lib/features/settings/domain/settings_schema";

  type Props = {
    setting: SettingEntry;
    lsp_config_status: LspProviderConfigStatus | null;
    on_lsp_open_config: () => void;
    on_lsp_reset_config: () => void;
  };

  let {
    setting,
    lsp_config_status,
    on_lsp_open_config,
    on_lsp_reset_config,
  }: Props = $props();

  const has_config = $derived(lsp_config_status?.has_config ?? false);
  const config_exists = $derived(lsp_config_status?.exists ?? false);
</script>

<SettingsRow label={setting.label}>
  {#snippet description()}
    {#if !has_config}
      {setting.description}
      <span class="SettingsDialog__hint"
        >The selected language server provider has no config file.</span
      >
    {:else if config_exists}
      {lsp_config_status?.config_path}
    {:else}
      No config file found — will be created on next LSP start
    {/if}
  {/snippet}

  <div class="flex gap-2">
    <Button
      variant="outline"
      size="sm"
      onclick={on_lsp_open_config}
      disabled={!has_config || !config_exists}
    >
      Reveal Config
    </Button>
    <Button
      variant="outline"
      size="sm"
      onclick={on_lsp_reset_config}
      disabled={!has_config}
    >
      <RotateCcw class="size-3.5 mr-1" />
      Reset to Defaults
    </Button>
  </div>
</SettingsRow>
