<script lang="ts">
  import { onMount } from "svelte";
  import { ACTION_IDS } from "$lib/app";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import { toast_error } from "$lib/shared/ui/error_toast";
  import { Button } from "$lib/components/ui/button";
  import type { AssistantPermissionPort } from "$lib/features/assistant";
  import type { SettingEntry } from "$lib/features/settings/domain/settings_schema";
  import type { Grant } from "$lib/generated/bindings";

  type Props = {
    setting: SettingEntry;
    permissions: AssistantPermissionPort;
  };

  let { setting, permissions }: Props = $props();

  const { action_registry } = use_app_context();

  let permission_grants = $state<Grant[]>([]);
  let permission_grants_loaded = $state(false);

  async function load_permission_grants() {
    try {
      permission_grants = await permissions.grants();
      permission_grants_loaded = true;
    } catch (e) {
      toast_error("Could not load agent permission grants", e);
    }
  }

  onMount(() => {
    void load_permission_grants();
  });

  async function revoke_permission_grant(grant: Grant) {
    await action_registry.execute(
      ACTION_IDS.assistant_undo_always_allow,
      grant,
    );
    await load_permission_grants();
  }
</script>

<div class="space-y-2">
  <div class="flex items-center justify-between">
    <div class="SettingsView__label-group">
      <span class="SettingsView__label">{setting.label}</span>
      <span class="SettingsView__description">{setting.description}</span>
    </div>
    <Button
      variant="outline"
      size="sm"
      onclick={() => void load_permission_grants()}
    >
      Refresh
    </Button>
  </div>
  {#if permission_grants_loaded}
    {#if permission_grants.length === 0}
      <p class="text-xs text-muted-foreground">No standing grants.</p>
    {:else}
      <div class="flex flex-col gap-1">
        {#each permission_grants as grant (grant.id)}
          <div
            class="flex items-center justify-between gap-2 rounded-md border px-2 py-1 text-xs"
          >
            <span
              class="max-h-48 min-w-0 overflow-y-auto whitespace-pre-wrap break-words"
              title={grant.vault_path}
              ><span class="font-medium">{grant.agent_id}</span> · Always allow {grant.description}</span
            >
            <Button
              variant="ghost"
              size="sm"
              class="h-6 text-destructive"
              onclick={() => void revoke_permission_grant(grant)}
            >
              Revoke
            </Button>
          </div>
        {/each}
      </div>
    {/if}
  {/if}
</div>
