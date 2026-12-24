<script lang="ts">
  import { toast_error } from "$lib/shared/ui/error_toast";
  import * as Select from "$lib/components/ui/select/index.js";
  import { Button } from "$lib/components/ui/button";
  import { Input } from "$lib/components/ui/input";
  import LoaderCircleIcon from "@lucide/svelte/icons/loader-circle";
  import CircleCheckIcon from "@lucide/svelte/icons/circle-check";
  import CircleXIcon from "@lucide/svelte/icons/circle-x";
  import { untrack } from "svelte";
  import { SvelteMap } from "svelte/reactivity";
  import { error_message } from "$lib/shared/utils/error_message";
  import type { EditorSettings } from "$lib/shared/types/editor_settings";
  import type { SettingEntry } from "$lib/features/settings/domain/settings_schema";
  import {
    format_cli_args,
    parse_cli_args,
    text_run_args,
    with_text_run_args,
  } from "$lib/features/settings/domain/cli_args";
  import {
    acp_agent_label,
    agent_capability,
    describe_default_provider,
    with_transport_kind,
    ACP_PRESET_LABELS,
    type AiCliProbe,
    type AiProviderProbeState,
  } from "$lib/features/ai";
  import type { AcpPresetId } from "$lib/generated/bindings";
  import type {
    AcpAgentSpec,
    AiProviderConfig,
    AiTransport,
  } from "$lib/shared/types/ai_provider_config";

  type Props = {
    setting: SettingEntry;
    editor_settings: EditorSettings;
    on_update: <K extends keyof EditorSettings>(
      key: K,
      value: EditorSettings[K],
    ) => void;
    on_ai_provider_detect: (config: AiProviderConfig) => Promise<AiCliProbe>;
    on_ai_provider_test: (config: AiProviderConfig) => Promise<string>;
    on_ai_key_set: (provider_id: string, key: string) => Promise<void>;
    on_ai_key_clear: (provider_id: string) => Promise<void>;
    on_ai_key_hint: (provider_id: string) => Promise<string | null>;
  };

  let {
    setting,
    editor_settings,
    on_update,
    on_ai_provider_detect,
    on_ai_provider_test,
    on_ai_key_set,
    on_ai_key_clear,
    on_ai_key_hint,
  }: Props = $props();

  const ai_settings_disabled = $derived(!editor_settings.ai_enabled);

  const transport_kind_options = [
    { value: "cli", label: "CLI" },
    { value: "api", label: "API" },
  ];

  const acp_agent_options = [
    { value: "none", label: "None (plain text CLI)" },
    ...Object.entries(ACP_PRESET_LABELS).map(([value, label]) => ({
      value,
      label,
    })),
    { value: "custom", label: "Custom ACP command" },
  ];

  function acp_preset_id(value: string): AcpPresetId | null {
    return value in ACP_PRESET_LABELS ? (value as AcpPresetId) : null;
  }

  function parse_args_input(value: string): string[] {
    return value
      .trim()
      .split(/\s+/)
      .filter((a) => a.length > 0);
  }

  function acp_option_value(spec: AcpAgentSpec | undefined): string {
    if (!spec) return "none";
    return spec.kind === "preset" ? spec.id : "custom";
  }

  function agent_capability_label(provider: AiProviderConfig): string {
    const capability = agent_capability(provider);
    if (!capability) return "Agent: not supported — plain text CLI";
    if (capability.backend === "native")
      return "Agent: native loop (OpenAI-compatible)";
    return `Agent: ${acp_agent_label(capability.acp)} via ACP`;
  }
  let editing_provider_id = $state<string | null>(null);
  let new_provider = $state<{
    id: string;
    name: string;
    transport_kind: "cli" | "api";
    command: string;
    args: string;
    base_url: string;
    api_key_env: string;
    model: string;
  } | null>(null);

  function update_provider(
    id: string,
    updates: {
      [K in keyof AiProviderConfig]?: AiProviderConfig[K] | undefined;
    },
  ) {
    const providers = [...editor_settings.ai_providers];
    const idx = providers.findIndex((p) => p.id === id);
    if (idx < 0) return;
    const merged = Object.assign({}, providers[idx]) as AiProviderConfig;
    for (const key of Object.keys(updates) as (keyof AiProviderConfig)[]) {
      const val = updates[key];
      if (val === undefined) {
        delete merged[key];
      } else {
        (merged as Record<string, unknown>)[key] = val;
      }
    }
    providers[idx] = merged;
    on_update("ai_providers", providers);
  }

  function remove_provider(id: string) {
    const providers = editor_settings.ai_providers.filter((p) => p.id !== id);
    on_update("ai_providers", providers);
    if (editor_settings.ai_default_provider_id === id) {
      on_update("ai_default_provider_id", "auto");
    }
  }

  const ai_probes = new SvelteMap<string, AiProviderProbeState>();
  let ai_probes_started = false;

  function probe_ai_provider(provider: AiProviderConfig) {
    if (provider.transport.kind !== "cli") return;
    ai_probes.set(provider.id, { state: "probing" });
    on_ai_provider_detect(provider)
      .then((probe) => ai_probes.set(provider.id, { state: "done", probe }))
      .catch((e) =>
        ai_probes.set(provider.id, {
          state: "done",
          probe: {
            status: "unknown",
            resolved_path: null,
            version: null,
            error: String(e),
          },
        }),
      );
  }

  type AiTestState =
    | { state: "testing" }
    | { state: "done"; ok: boolean; message: string };

  const ai_tests = new SvelteMap<string, AiTestState>();

  function test_ai_provider(provider: AiProviderConfig) {
    ai_tests.set(provider.id, { state: "testing" });
    if (provider.transport.kind === "cli") probe_ai_provider(provider);
    const started = performance.now();
    on_ai_provider_test(provider)
      .then((message) => {
        const secs = ((performance.now() - started) / 1000).toFixed(1);
        ai_tests.set(provider.id, {
          state: "done",
          ok: true,
          message: `${message} (${secs}s)`,
        });
      })
      .catch((e) =>
        ai_tests.set(provider.id, {
          state: "done",
          ok: false,
          message: String(e),
        }),
      );
  }

  type AiKeyState = { hint: string | null; failure: string | null };

  const ai_keys = new SvelteMap<string, AiKeyState>();
  const ai_key_inputs = new SvelteMap<string, string>();

  function load_ai_key_hint(provider_id: string) {
    ai_keys.set(provider_id, { hint: null, failure: null });
    on_ai_key_hint(provider_id)
      .then((hint) => ai_keys.set(provider_id, { hint, failure: null }))
      .catch((e) =>
        ai_keys.set(provider_id, { hint: null, failure: error_message(e) }),
      );
  }

  const api_provider_ids = $derived(
    editor_settings.ai_providers
      .filter((provider) => provider.transport.kind === "api")
      .map((provider) => provider.id),
  );
  let shown_key_ids: string[] = [];

  $effect(() => {
    const ids = api_provider_ids;
    untrack(() => {
      const added = ids.filter((id) => !shown_key_ids.includes(id));
      shown_key_ids = ids;
      added.forEach(load_ai_key_hint);
    });
  });

  function save_ai_key(provider_id: string) {
    const key = (ai_key_inputs.get(provider_id) ?? "").trim();
    if (!key) return;
    on_ai_key_set(provider_id, key)
      .then(() => {
        ai_key_inputs.delete(provider_id);
        load_ai_key_hint(provider_id);
      })
      .catch((e) => toast_error("Could not store the API key", e));
  }

  function clear_ai_key(provider_id: string) {
    on_ai_key_clear(provider_id)
      .then(() => ai_keys.set(provider_id, { hint: null, failure: null }))
      .catch((e) => toast_error("Could not clear the API key", e));
  }

  $effect(() => {
    if (ai_probes_started) return;
    ai_probes_started = true;
    for (const provider of editor_settings.ai_providers) {
      probe_ai_provider(provider);
    }
  });

  const default_provider_sentence = $derived(
    describe_default_provider(
      editor_settings.ai_default_provider_id,
      editor_settings.ai_providers,
      ai_probes,
    ),
  );

  function provider_summary(p: AiProviderConfig): string {
    if (p.transport.kind === "cli") {
      const parts = [
        p.transport.command,
        format_cli_args(text_run_args(p.transport)),
      ];
      return parts.join(" ");
    }
    return p.transport.base_url;
  }

  function add_provider() {
    if (!new_provider || !new_provider.id.trim() || !new_provider.name.trim())
      return;
    const trimmed_model = new_provider.model.trim();
    let provider: AiProviderConfig;
    if (new_provider.transport_kind === "api") {
      if (!new_provider.base_url.trim()) return;
      provider = {
        id: new_provider.id.trim(),
        name: new_provider.name.trim(),
        transport: {
          kind: "api",
          base_url: new_provider.base_url.trim(),
          ...(new_provider.api_key_env.trim()
            ? { api_key_env: new_provider.api_key_env.trim() }
            : {}),
        },
        ...(trimmed_model ? { model: trimmed_model } : {}),
      };
    } else {
      if (!new_provider.command.trim()) return;
      const args = parse_cli_args(new_provider.args);
      provider = {
        id: new_provider.id.trim(),
        name: new_provider.name.trim(),
        transport: {
          kind: "cli",
          command: new_provider.command.trim(),
          args,
        },
        ...(trimmed_model ? { model: trimmed_model } : {}),
      };
    }
    const providers = [...editor_settings.ai_providers, provider];
    on_update("ai_providers", providers);
    new_provider = null;
  }

  function move_provider(id: string, direction: -1 | 1) {
    const providers = [...editor_settings.ai_providers];
    const idx = providers.findIndex((p) => p.id === id);
    const target = idx + direction;
    if (target < 0 || target >= providers.length) return;
    const tmp = providers[idx]!;
    providers[idx] = providers[target]!;
    providers[target] = tmp;
    on_update("ai_providers", providers);
  }
</script>

{#if !ai_settings_disabled && default_provider_sentence}
  <p class="text-xs text-muted-foreground">
    {default_provider_sentence}
  </p>
{/if}
<div class="space-y-2">
  <div class="flex items-center justify-between">
    <div class="SettingsView__label-group">
      <span class="SettingsView__label">{setting.label}</span>
      <span class="SettingsView__description">{setting.description}</span>
    </div>
  </div>

  {#each editor_settings.ai_providers as provider, i (provider.id)}
    {@const test_entry = ai_tests.get(provider.id)}
    <div class="rounded-md border p-3 space-y-2">
      <div class="flex items-center justify-between gap-2">
        <div class="min-w-0 flex-1">
          <span class="text-sm font-medium">{provider.name}</span>
          {#if provider.model}
            <span class="ml-2 text-xs text-muted-foreground"
              >({provider.model})</span
            >
          {/if}
          {#if provider.transport.kind === "cli"}
            {@const probe_entry = ai_probes.get(provider.id)}
            {#if !probe_entry || probe_entry.state === "probing"}
              <span
                class="ml-2 inline-flex items-center gap-1 text-xs text-muted-foreground"
              >
                <LoaderCircleIcon class="size-3 animate-spin" />
                Checking…
              </span>
            {:else if probe_entry.probe.status === "present"}
              <span
                class="ml-2 inline-flex items-center gap-1 text-xs text-emerald-600 dark:text-emerald-400"
              >
                <CircleCheckIcon class="size-3" />
                Installed{probe_entry.probe.version
                  ? ` · v${probe_entry.probe.version}`
                  : ""}
              </span>
            {:else if probe_entry.probe.status === "missing"}
              <span
                class="ml-2 inline-flex items-center gap-1 text-xs text-destructive"
              >
                <CircleXIcon class="size-3" />
                Not installed
              </span>
              {#if provider.install_url}
                <a
                  class="ml-1 text-xs text-muted-foreground underline"
                  href={provider.install_url}
                  target="_blank"
                  rel="noreferrer">Install</a
                >
              {/if}
            {:else}
              <span class="ml-2 text-xs text-muted-foreground"
                >Availability unknown</span
              >
            {/if}
          {:else}
            <span class="ml-2 text-xs text-muted-foreground"
              >Checked at request time</span
            >
          {/if}
          <div class="text-xs text-muted-foreground font-mono truncate">
            {provider_summary(provider)}
          </div>
          {#if test_entry?.state === "done"}
            <div
              class={test_entry.ok
                ? "text-xs text-emerald-600 dark:text-emerald-400"
                : "text-xs text-destructive"}
            >
              {test_entry.message}
            </div>
          {/if}
        </div>
        <div class="flex items-center gap-1">
          <Button
            variant="ghost"
            size="sm"
            onclick={() => test_ai_provider(provider)}
            disabled={ai_settings_disabled || test_entry?.state === "testing"}
          >
            {test_entry?.state === "testing" ? "Testing…" : "Test"}
          </Button>
          <button
            type="button"
            class="SettingsView__reset"
            onclick={() => move_provider(provider.id, -1)}
            disabled={ai_settings_disabled || i === 0}
            title="Move up"
          >
            ▲
          </button>
          <button
            type="button"
            class="SettingsView__reset"
            onclick={() => move_provider(provider.id, 1)}
            disabled={ai_settings_disabled ||
              i === editor_settings.ai_providers.length - 1}
            title="Move down"
          >
            ▼
          </button>
          <Button
            variant="ghost"
            size="sm"
            onclick={() =>
              (editing_provider_id =
                editing_provider_id === provider.id ? null : provider.id)}
            disabled={ai_settings_disabled}
          >
            {editing_provider_id === provider.id ? "Done" : "Edit"}
          </Button>
          {#if !provider.is_preset}
            <Button
              variant="ghost"
              size="sm"
              onclick={() => remove_provider(provider.id)}
              disabled={ai_settings_disabled}
            >
              Remove
            </Button>
          {/if}
        </div>
      </div>

      {#if editing_provider_id === provider.id}
        <div class="space-y-2 border-t pt-2">
          <div class="flex items-center gap-2">
            <span class="w-20 text-xs text-muted-foreground">Name</span>
            <Input
              type="text"
              value={provider.name}
              class="flex-1"
              disabled={ai_settings_disabled}
              oninput={(e: Event & { currentTarget: HTMLInputElement }) =>
                update_provider(provider.id, {
                  name: e.currentTarget.value,
                })}
            />
          </div>
          {#if !provider.is_preset}
            <div class="flex items-center gap-2">
              <span class="w-20 text-xs text-muted-foreground">Transport</span>
              <Select.Root
                type="single"
                value={provider.transport.kind}
                disabled={ai_settings_disabled}
                onValueChange={(v: string | undefined) => {
                  if (!v) return;
                  update_provider(provider.id, {
                    transport: with_transport_kind(
                      provider,
                      v as AiTransport["kind"],
                    ).transport,
                  });
                }}
              >
                <Select.Trigger class="flex-1">
                  <span data-slot="select-value"
                    >{transport_kind_options.find(
                      (o) => o.value === provider.transport.kind,
                    )?.label ?? provider.transport.kind}</span
                  >
                </Select.Trigger>
                <Select.Content>
                  {#each transport_kind_options as opt (opt.value)}
                    <Select.Item value={opt.value}>{opt.label}</Select.Item>
                  {/each}
                </Select.Content>
              </Select.Root>
            </div>
          {/if}
          {#if provider.transport.kind === "cli"}
            <div class="flex items-center gap-2">
              <span class="w-20 text-xs text-muted-foreground">Command</span>
              <Input
                type="text"
                value={provider.transport.command}
                class="flex-1"
                disabled={ai_settings_disabled}
                oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
                  if (provider.transport.kind !== "cli") return;
                  update_provider(provider.id, {
                    transport: {
                      ...provider.transport,
                      command: e.currentTarget.value,
                    },
                  });
                }}
              />
            </div>
            <div class="flex items-center gap-2">
              <span class="w-20 text-xs text-muted-foreground"
                >{provider.transport.stream_args
                  ? "Text run args"
                  : "Args"}</span
              >
              <Input
                type="text"
                value={format_cli_args(text_run_args(provider.transport))}
                class="flex-1 font-mono text-xs"
                placeholder={"{model} or -p {prompt} or {output_file}"}
                disabled={ai_settings_disabled}
                oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
                  if (provider.transport.kind !== "cli") return;
                  update_provider(provider.id, {
                    transport: with_text_run_args(
                      provider.transport,
                      parse_cli_args(e.currentTarget.value),
                    ),
                  });
                }}
              />
            </div>
            {#if provider.transport.stream_args}
              <div class="flex items-center gap-2">
                <span class="w-20 text-xs text-muted-foreground"
                  >One-shot args</span
                >
                <Input
                  type="text"
                  value={format_cli_args(provider.transport.args)}
                  class="flex-1 font-mono text-xs"
                  disabled={ai_settings_disabled}
                  oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
                    if (provider.transport.kind !== "cli") return;
                    update_provider(provider.id, {
                      transport: {
                        ...provider.transport,
                        args: parse_cli_args(e.currentTarget.value),
                      },
                    });
                  }}
                />
              </div>
              <p class="text-xs text-muted-foreground">
                Ask, Edit and inline AI use the text run args. Plugins and IWE
                transforms use the one-shot args.
              </p>
            {/if}
          {:else if provider.transport.kind === "api"}
            <div class="flex items-center gap-2">
              <span class="w-20 text-xs text-muted-foreground">Base URL</span>
              <Input
                type="text"
                value={provider.transport.base_url}
                class="flex-1"
                disabled={ai_settings_disabled}
                oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
                  const t: AiTransport = {
                    kind: "api",
                    base_url: e.currentTarget.value,
                  };
                  const key =
                    provider.transport.kind === "api"
                      ? provider.transport.api_key_env
                      : undefined;
                  if (key) t.api_key_env = key;
                  update_provider(provider.id, { transport: t });
                }}
              />
            </div>
            <div class="flex items-center gap-2">
              <span class="w-20 text-xs text-muted-foreground">API Key Env</span
              >
              <Input
                type="text"
                value={provider.transport.api_key_env ?? ""}
                class="flex-1"
                placeholder="e.g. OPENAI_API_KEY"
                disabled={ai_settings_disabled}
                oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
                  const t: AiTransport = {
                    kind: "api",
                    base_url:
                      provider.transport.kind === "api"
                        ? provider.transport.base_url
                        : "",
                  };
                  const key = e.currentTarget.value;
                  if (key) t.api_key_env = key;
                  update_provider(provider.id, { transport: t });
                }}
              />
            </div>
            {@const ai_key = ai_keys.get(provider.id)}
            <div class="flex items-center gap-2">
              <span class="w-20 text-xs text-muted-foreground">API Key</span>
              <Input
                type="password"
                value={ai_key_inputs.get(provider.id) ?? ""}
                class="flex-1"
                autocomplete="off"
                placeholder={ai_key?.failure
                  ? "Keychain unavailable"
                  : ai_key?.hint
                    ? `${ai_key.hint} (stored in keychain)`
                    : "Stored in OS keychain; env var is fallback"}
                disabled={ai_settings_disabled}
                oninput={(e: Event & { currentTarget: HTMLInputElement }) =>
                  ai_key_inputs.set(provider.id, e.currentTarget.value)}
              />
              <Button
                variant="ghost"
                size="sm"
                onclick={() => save_ai_key(provider.id)}
                disabled={ai_settings_disabled ||
                  !(ai_key_inputs.get(provider.id) ?? "").trim()}
              >
                {ai_key?.hint ? "Replace" : "Set"}
              </Button>
              {#if ai_key?.hint}
                <Button
                  variant="ghost"
                  size="sm"
                  onclick={() => clear_ai_key(provider.id)}
                  disabled={ai_settings_disabled}
                >
                  Clear
                </Button>
              {/if}
            </div>
            {#if ai_key?.failure}
              <p role="alert" class="text-xs text-destructive">
                {ai_key.failure}
              </p>
            {/if}
          {/if}
          <div class="flex items-center gap-2">
            <span class="w-20 text-xs text-muted-foreground">Model</span>
            <Input
              type="text"
              value={provider.model ?? ""}
              class="flex-1"
              placeholder="Optional"
              disabled={ai_settings_disabled}
              oninput={(e: Event & { currentTarget: HTMLInputElement }) =>
                update_provider(provider.id, {
                  model: e.currentTarget.value || undefined,
                })}
            />
          </div>
          <div class="flex items-center gap-2">
            <span class="w-20 text-xs text-muted-foreground">Context</span>
            <Input
              type="number"
              min="1000"
              step="1000"
              value={provider.context_window_tokens ?? ""}
              class="flex-1"
              placeholder="Unknown"
              disabled={ai_settings_disabled}
              oninput={(e: Event & { currentTarget: HTMLInputElement }) =>
                update_provider(provider.id, {
                  context_window_tokens: e.currentTarget.value
                    ? Number(e.currentTarget.value)
                    : undefined,
                })}
            />
            <span class="text-xs text-muted-foreground">tokens</span>
          </div>
          {#if provider.context_window_tokens === undefined}
            <p class="pl-22 text-xs text-muted-foreground">
              Enter the size of the model's context window. Without it, Ask uses
              a fixed budget for note text, which can be too large for a small
              local model.
            </p>
          {/if}
          <div class="flex items-center gap-2">
            <span class="w-20 text-xs text-muted-foreground">Install URL</span>
            <Input
              type="text"
              value={provider.install_url ?? ""}
              class="flex-1"
              placeholder="Optional"
              disabled={ai_settings_disabled}
              oninput={(e: Event & { currentTarget: HTMLInputElement }) =>
                update_provider(provider.id, {
                  install_url: e.currentTarget.value || undefined,
                })}
            />
          </div>
          {#if !provider.is_preset && provider.transport.kind === "cli"}
            {@const acp_value = acp_option_value(provider.transport.acp)}
            <div class="flex items-center gap-2">
              <span class="w-20 text-xs text-muted-foreground">ACP agent</span>
              <Select.Root
                type="single"
                value={acp_value}
                disabled={ai_settings_disabled}
                onValueChange={(v: string | undefined) => {
                  if (!v || provider.transport.kind !== "cli") return;
                  const { acp: _, ...rest } = provider.transport;
                  const preset = acp_preset_id(v);
                  const acp: AcpAgentSpec | null = preset
                    ? { kind: "preset", id: preset }
                    : v === "custom"
                      ? { kind: "custom", command: "", args: [] }
                      : null;
                  update_provider(provider.id, {
                    transport: acp ? { ...rest, acp } : rest,
                  });
                }}
              >
                <Select.Trigger class="flex-1">
                  <span data-slot="select-value"
                    >{acp_agent_options.find((o) => o.value === acp_value)
                      ?.label ?? acp_value}</span
                  >
                </Select.Trigger>
                <Select.Content>
                  {#each acp_agent_options as opt (opt.value)}
                    <Select.Item value={opt.value}>{opt.label}</Select.Item>
                  {/each}
                </Select.Content>
              </Select.Root>
            </div>
            {#if provider.transport.acp?.kind === "custom"}
              {@const custom = provider.transport.acp}
              <div class="flex items-center gap-2">
                <span class="w-20 text-xs text-muted-foreground">ACP cmd</span>
                <Input
                  value={custom.command}
                  class="flex-1"
                  placeholder="my-acp-agent"
                  disabled={ai_settings_disabled}
                  oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
                    if (provider.transport.kind !== "cli") return;
                    update_provider(provider.id, {
                      transport: {
                        ...provider.transport,
                        acp: {
                          ...custom,
                          command: e.currentTarget.value,
                        },
                      },
                    });
                  }}
                />
              </div>
              <div class="flex items-center gap-2">
                <span class="w-20 text-xs text-muted-foreground">ACP args</span>
                <Input
                  value={custom.args.join(" ")}
                  class="flex-1"
                  placeholder="--stdio"
                  disabled={ai_settings_disabled}
                  oninput={(e: Event & { currentTarget: HTMLInputElement }) => {
                    if (provider.transport.kind !== "cli") return;
                    update_provider(provider.id, {
                      transport: {
                        ...provider.transport,
                        acp: {
                          ...custom,
                          args: parse_args_input(e.currentTarget.value),
                        },
                      },
                    });
                  }}
                />
              </div>
            {/if}
          {/if}
          <p class="text-xs text-muted-foreground">
            {agent_capability_label(provider)}
          </p>
        </div>
      {/if}
    </div>
  {/each}

  {#if new_provider}
    <div class="rounded-md border border-dashed p-3 space-y-2">
      <div class="flex items-center gap-2">
        <span class="w-20 text-xs text-muted-foreground">ID</span>
        <Input
          type="text"
          bind:value={new_provider.id}
          class="flex-1"
          placeholder="unique-id"
          disabled={ai_settings_disabled}
        />
      </div>
      <div class="flex items-center gap-2">
        <span class="w-20 text-xs text-muted-foreground">Name</span>
        <Input
          type="text"
          bind:value={new_provider.name}
          class="flex-1"
          placeholder="My Provider"
          disabled={ai_settings_disabled}
        />
      </div>
      <div class="flex items-center gap-2">
        <span class="w-20 text-xs text-muted-foreground">Transport</span>
        <Select.Root
          type="single"
          value={new_provider.transport_kind}
          disabled={ai_settings_disabled}
          onValueChange={(v: string | undefined) => {
            if (v && new_provider)
              new_provider.transport_kind = v as "cli" | "api";
          }}
        >
          <Select.Trigger class="flex-1">
            <span data-slot="select-value"
              >{transport_kind_options.find(
                (o) => o.value === new_provider!.transport_kind,
              )?.label ?? new_provider!.transport_kind}</span
            >
          </Select.Trigger>
          <Select.Content>
            {#each transport_kind_options as opt (opt.value)}
              <Select.Item value={opt.value}>{opt.label}</Select.Item>
            {/each}
          </Select.Content>
        </Select.Root>
      </div>
      {#if new_provider.transport_kind === "cli"}
        <div class="flex items-center gap-2">
          <span class="w-20 text-xs text-muted-foreground">Command</span>
          <Input
            type="text"
            bind:value={new_provider.command}
            class="flex-1"
            placeholder="/absolute/path/to/binary"
            disabled={ai_settings_disabled}
          />
        </div>
        <div class="flex items-center gap-2">
          <span class="w-20 text-xs text-muted-foreground">Args</span>
          <Input
            type="text"
            bind:value={new_provider.args}
            class="flex-1 font-mono text-xs"
            placeholder={"{model} or -p {prompt} or {output_file}"}
            disabled={ai_settings_disabled}
          />
        </div>
      {:else}
        <div class="flex items-center gap-2">
          <span class="w-20 text-xs text-muted-foreground">Base URL</span>
          <Input
            type="text"
            bind:value={new_provider.base_url}
            class="flex-1"
            placeholder="https://api.openai.com/v1"
            disabled={ai_settings_disabled}
          />
        </div>
        <div class="flex items-center gap-2">
          <span class="w-20 text-xs text-muted-foreground">API Key Env</span>
          <Input
            type="text"
            bind:value={new_provider.api_key_env}
            class="flex-1"
            placeholder="OPENAI_API_KEY"
            disabled={ai_settings_disabled}
          />
        </div>
      {/if}
      <div class="flex items-center gap-2">
        <span class="w-20 text-xs text-muted-foreground">Model</span>
        <Input
          type="text"
          bind:value={new_provider.model}
          class="flex-1"
          placeholder="Optional"
          disabled={ai_settings_disabled}
        />
      </div>
      <div class="flex justify-end gap-2">
        <Button
          variant="outline"
          size="sm"
          onclick={() => (new_provider = null)}>Cancel</Button
        >
        <Button
          size="sm"
          onclick={add_provider}
          disabled={!new_provider.id.trim() ||
            !new_provider.name.trim() ||
            (new_provider.transport_kind === "cli"
              ? !new_provider.command.trim()
              : !new_provider.base_url.trim())}>Add</Button
        >
      </div>
    </div>
  {:else}
    <Button
      variant="outline"
      size="sm"
      onclick={() =>
        (new_provider = {
          id: "",
          name: "",
          transport_kind: "cli",
          command: "",
          args: "",
          base_url: "",
          api_key_env: "",
          model: "",
        })}
      disabled={ai_settings_disabled}
    >
      Add Provider
    </Button>
  {/if}
</div>
