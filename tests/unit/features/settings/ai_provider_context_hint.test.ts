/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingEntry } from "$lib/features/settings/domain/settings_schema";
import AiProvidersSlot from "$lib/features/settings/ui/slots/ai_providers_slot.svelte";
import {
  BUILTIN_PROVIDER_PRESETS,
  type AiProviderConfig,
} from "$lib/shared/types/ai_provider_config";
import {
  DEFAULT_EDITOR_SETTINGS,
  type EditorSettings,
} from "$lib/shared/types/editor_settings";
import { flushSync, mount, unmount } from "../../helpers/svelte_client_runtime";
import { create_replaceable_props } from "../../helpers/reactive_props.svelte";

const HINT = "Enter the size of the model's context window";

let teardown: (() => void) | null = null;

afterEach(() => {
  teardown?.();
  teardown = null;
});

function preset(id: string): AiProviderConfig {
  const found = BUILTIN_PROVIDER_PRESETS.find((p) => p.id === id);
  if (!found) throw new Error(`no preset ${id}`);
  return structuredClone(found);
}

function open_editor(provider: AiProviderConfig) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const form = create_replaceable_props({
    setting: { label: "Providers", description: "CLI" } as SettingEntry,
    editor_settings: {
      ...DEFAULT_EDITOR_SETTINGS,
      ai_enabled: true,
      ai_providers: [provider],
    } as EditorSettings,
    on_update: (key: string, value: unknown) => {
      form.replace({
        editor_settings: { ...form.props.editor_settings, [key]: value },
      });
    },
    on_ai_provider_detect: vi.fn().mockResolvedValue({
      status: "present",
      resolved_path: null,
      version: null,
      error: null,
    }),
    on_ai_provider_test: vi.fn(),
    on_ai_key_set: vi.fn(),
    on_ai_key_clear: vi.fn(),
    on_ai_key_hint: vi.fn().mockResolvedValue(null),
  });
  const app = mount(AiProvidersSlot, { target, props: form.props });
  teardown = () => {
    void unmount(app);
    target.remove();
  };
  flushSync();
  [...target.querySelectorAll("button")]
    .find((b) => b.textContent.trim() === "Edit")
    ?.click();
  flushSync();
  return target;
}

function type_window(target: HTMLElement, value: string) {
  const input = target.querySelector<HTMLInputElement>('input[type="number"]');
  if (!input) throw new Error("no context window field");
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
  flushSync();
}

describe("context window hint of an AI provider", () => {
  it("asks for the window size when the provider declares none", () => {
    expect(open_editor(preset("ollama")).textContent).toContain(HINT);
  });

  it("shows no hint for a provider that declares its window", () => {
    const target = open_editor(preset("claude"));

    expect(target.querySelector('input[type="number"]')).not.toBeNull();
    expect(target.textContent).not.toContain(HINT);
  });

  it("removes the hint when the user enters the size, and shows it again when the field is empty", () => {
    const target = open_editor(preset("ollama"));

    type_window(target, "32000");
    expect(target.textContent).not.toContain(HINT);

    type_window(target, "");
    expect(target.textContent).toContain(HINT);
  });
});
