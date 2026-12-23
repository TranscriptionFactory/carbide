<script lang="ts">
  import * as Select from "$lib/components/ui/select/index.js";
  import * as Switch from "$lib/components/ui/switch/index.js";
  import { Slider } from "$lib/components/ui/slider";
  import { Input } from "$lib/components/ui/input";
  import RotateCcw from "@lucide/svelte/icons/rotate-ccw";
  import SettingsRow from "$lib/features/settings/ui/rows/settings_row.svelte";
  import {
    DEFAULT_EDITOR_SETTINGS,
    type EditorSettings,
  } from "$lib/shared/types/editor_settings";
  import type {
    SettingEntry,
    SettingKey,
  } from "$lib/features/settings/domain/settings_schema";
  import { is_vault_scoped } from "$lib/features/settings/domain/settings_catalog";
  import {
    is_setting_enabled,
    setting_disabled_hint,
    setting_notice,
    setting_options,
    slider_display_value,
    slider_stored_value,
  } from "$lib/features/settings/domain/setting_values";

  type Props = {
    setting: SettingEntry;
    key: SettingKey;
    settings: EditorSettings;
    on_update: (key: SettingKey, value: unknown) => void;
  };

  let { setting, key, settings, on_update }: Props = $props();

  const control = $derived(setting.control);
  const value = $derived(settings[key]);
  const default_value = $derived(DEFAULT_EDITOR_SETTINGS[key]);
  const enabled = $derived(is_setting_enabled(setting, settings));
  const disabled_hint = $derived(setting_disabled_hint(setting, settings));
  const notice = $derived(setting_notice(setting, settings));
  const options = $derived(
    control.kind === "select" ? setting_options(control, settings) : [],
  );
  const selected_index = $derived(
    options.findIndex((option) => option.value === value),
  );

  const slider_value = $derived(
    control.kind === "slider"
      ? slider_display_value(control, value as number)
      : 0,
  );

  function update(next: unknown) {
    on_update(key, next);
  }
</script>

<SettingsRow
  label={setting.label}
  vault_scoped={is_vault_scoped(setting)}
  layout={control.kind === "textarea" ? "column" : "inline"}
>
  {#snippet description()}
    {setting.description}
    {#if disabled_hint}
      <span class="SettingsView__hint">{disabled_hint}</span>
    {/if}
    {#if notice}
      <span class="SettingsView__hint">{notice}</span>
    {/if}
  {/snippet}

  {#if control.kind === "textarea"}
    <textarea
      class="border-input bg-background text-foreground placeholder:text-muted-foreground focus-visible:ring-ring w-full resize-y rounded-md border px-3 py-2 text-sm focus-visible:ring-1 focus-visible:outline-none"
      rows={4}
      value={value as string}
      disabled={!enabled}
      placeholder={control.placeholder}
      oninput={(e: Event & { currentTarget: HTMLTextAreaElement }) => {
        update(e.currentTarget.value);
      }}
    ></textarea>
  {:else}
    <div class="flex items-center gap-3">
      {#if control.kind === "toggle"}
        <Switch.Root
          checked={value as boolean}
          disabled={!enabled}
          onCheckedChange={(checked: boolean) => {
            update(checked);
          }}
        />
      {:else if control.kind === "select"}
        <Select.Root
          type="single"
          value={String(selected_index)}
          disabled={!enabled}
          onValueChange={(index: string | undefined) => {
            const option =
              index === undefined ? undefined : options[Number(index)];
            if (option) update(option.value);
          }}
        >
          <Select.Trigger class={control.width}>
            <span data-slot="select-value"
              >{options[selected_index]?.label ?? String(value)}</span
            >
          </Select.Trigger>
          <Select.Content>
            {#each options as option, index (index)}
              <Select.Item value={String(index)}>{option.label}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      {:else if control.kind === "slider"}
        <Slider
          type="single"
          value={slider_value}
          disabled={!enabled}
          onValueChange={(next: number | undefined) => {
            if (next !== undefined) update(slider_stored_value(control, next));
          }}
          min={control.min}
          max={control.max}
          step={control.step}
          class="w-24"
        />
        <span class="text-sm tabular-nums min-w-8 text-right"
          >{slider_value.toFixed(control.decimals)}{control.unit}</span
        >
      {:else if control.kind === "text"}
        <Input
          type="text"
          value={value as string}
          disabled={!enabled}
          oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
            update(e.currentTarget.value);
          }}
          class={control.width}
          placeholder={typeof control.placeholder === "function"
            ? control.placeholder(settings)
            : control.placeholder}
        />
      {/if}
      {#if setting.resettable}
        <button
          type="button"
          class="SettingsView__reset"
          onclick={() => {
            update(default_value);
          }}
          disabled={!enabled || value === default_value}
          title="Reset to default"
          aria-label={`Reset ${setting.label} to default`}
        >
          <RotateCcw />
        </button>
      {/if}
    </div>
  {/if}
</SettingsRow>
