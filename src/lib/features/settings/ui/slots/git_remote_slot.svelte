<script lang="ts">
  import { Input } from "$lib/components/ui/input";
  import SettingsRow from "$lib/features/settings/ui/rows/settings_row.svelte";
  import type { SettingEntry } from "$lib/features/settings/domain/settings_schema";
  import { is_vault_scoped } from "$lib/features/settings/domain/settings_catalog";

  type Props = {
    setting: SettingEntry;
    git_enabled: boolean;
    git_remote_url: string;
    on_git_remote_url_change: (url: string) => void;
  };

  let {
    setting,
    git_enabled,
    git_remote_url,
    on_git_remote_url_change,
  }: Props = $props();
</script>

<SettingsRow label={setting.label} vault_scoped={is_vault_scoped(setting)}>
  {#snippet description()}
    {git_enabled
      ? setting.description
      : "Initialize Git for this vault before configuring a remote"}
  {/snippet}

  <div class="flex items-center gap-3">
    <Input
      type="text"
      value={git_remote_url}
      oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
        on_git_remote_url_change(e.currentTarget.value);
      }}
      class="w-72"
      placeholder="git@github.com:owner/repo.git"
    />
  </div>
</SettingsRow>
