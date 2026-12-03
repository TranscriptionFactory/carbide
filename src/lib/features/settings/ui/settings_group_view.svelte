<script lang="ts">
  import type { Snippet } from "svelte";
  import SettingField from "$lib/features/settings/ui/rows/setting_field.svelte";
  import type { EditorSettings } from "$lib/shared/types/editor_settings";
  import type {
    SettingEntry,
    SettingKey,
    SettingsGroup,
    SettingsSlotId,
  } from "$lib/features/settings/domain/settings_schema";
  import { group_sections } from "$lib/features/settings/domain/settings_catalog";

  type Props = {
    group: SettingsGroup;
    settings: EditorSettings;
    highlighted_id: string | null;
    on_update: (key: SettingKey, value: unknown) => void;
    slot_content: Snippet<[SettingEntry, SettingsSlotId]>;
  };

  let { group, settings, highlighted_id, on_update, slot_content }: Props =
    $props();

  const sections = $derived(group_sections(group));
</script>

{#each sections as section, index (section.name)}
  {#if index > 0}
    <div class="SettingsDialog__section-divider"></div>
  {/if}
  <h3 class="SettingsDialog__section-subheader">{section.name}</h3>
  <div class="SettingsDialog__section-content">
    {#each section.entries as setting (setting.id)}
      <div
        class="SettingsDialog__entry"
        class:SettingsDialog__entry--highlighted={highlighted_id === setting.id}
        data-setting-id={setting.id}
        data-setting-slot={setting.control.kind === "slot" ? "" : undefined}
      >
        {#if setting.control.kind === "slot"}
          {@render slot_content(setting, setting.control.slot)}
        {:else if setting.key}
          <SettingField {setting} key={setting.key} {settings} {on_update} />
        {/if}
      </div>
    {/each}
  </div>
{/each}
