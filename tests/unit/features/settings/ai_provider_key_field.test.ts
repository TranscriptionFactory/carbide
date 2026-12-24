/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingEntry } from "$lib/features/settings/domain/settings_schema";
import AiProvidersSlot from "$lib/features/settings/ui/slots/ai_providers_slot.svelte";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import {
  DEFAULT_EDITOR_SETTINGS,
  type EditorSettings,
} from "$lib/shared/types/editor_settings";
import { flushSync, mount, unmount } from "../../helpers/svelte_client_runtime";
import { create_replaceable_props } from "../../helpers/reactive_props.svelte";

const LOCKED =
  "Keychain unavailable: Couldn't access platform storage: the store is locked";

let teardown: (() => void) | null = null;

afterEach(() => {
  teardown?.();
  teardown = null;
});

function api_provider(id: string): AiProviderConfig {
  return {
    id,
    name: id,
    transport: { kind: "api", base_url: "http://localhost:1234/v1" },
  };
}

async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  flushSync();
}

async function open_slot(
  providers: AiProviderConfig[],
  on_ai_key_hint: (id: string) => Promise<string | null>,
) {
  const target = document.createElement("div");
  document.body.appendChild(target);
  const on_ai_key_set = vi.fn().mockResolvedValue(undefined);
  const form = create_replaceable_props({
    setting: { label: "Providers", description: "" } as SettingEntry,
    editor_settings: {
      ...DEFAULT_EDITOR_SETTINGS,
      ai_enabled: true,
      ai_providers: providers,
    } as EditorSettings,
    on_update: (key: string, value: unknown) => {
      form.replace({
        editor_settings: { ...form.props.editor_settings, [key]: value },
      });
    },
    on_ai_provider_detect: vi.fn(),
    on_ai_provider_test: vi.fn(),
    on_ai_key_set,
    on_ai_key_clear: vi.fn(),
    on_ai_key_hint,
  });
  const app = mount(AiProvidersSlot, { target, props: form.props });
  teardown = () => {
    void unmount(app);
    target.remove();
  };
  await settle();

  function click(label: string) {
    const button = [...target.querySelectorAll("button")].find(
      (b) => b.textContent.trim() === label,
    );
    if (!button) throw new Error(`no button ${label}`);
    button.click();
    flushSync();
  }
  function type(input: HTMLInputElement | null, value: string) {
    if (!input) throw new Error("no input");
    input.value = value;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    flushSync();
  }
  function set_providers(ai_providers: AiProviderConfig[]) {
    form.replace({
      editor_settings: { ...form.props.editor_settings, ai_providers },
    });
    flushSync();
  }
  function key_input() {
    const input = target.querySelector<HTMLInputElement>(
      'input[type="password"]',
    );
    if (!input) throw new Error("no key field");
    return input;
  }
  return { target, click, type, set_providers, key_input, on_ai_key_set };
}

describe("API key field of an AI provider", () => {
  it("shows the hint that the key store gives", async () => {
    const slot = await open_slot([api_provider("a")], () =>
      Promise.resolve("••••wxyz"),
    );
    slot.click("Edit");
    expect(slot.key_input().placeholder).toBe("••••wxyz (stored in keychain)");
    expect(slot.target.textContent).toContain("Clear");
  });

  it("shows no part of a short key after it is stored", async () => {
    let stored: string | null = null;
    const slot = await open_slot([api_provider("a")], () =>
      Promise.resolve(stored),
    );
    slot.click("Edit");
    slot.type(slot.key_input(), "abcd");
    stored = "••••";
    slot.click("Set");
    await settle();
    expect(slot.on_ai_key_set).toHaveBeenCalledWith("a", "abcd");
    expect(slot.key_input().placeholder).toBe("•••• (stored in keychain)");
  });

  it("shows a store failure and not the text for no key", async () => {
    const slot = await open_slot([api_provider("a")], () =>
      Promise.reject(new Error(LOCKED)),
    );
    slot.click("Edit");
    expect(slot.target.querySelector('[role="alert"]')?.textContent).toContain(
      LOCKED,
    );
    expect(slot.key_input().placeholder).not.toContain("Stored in OS keychain");
  });

  it("removes the store failure when the store answers again", async () => {
    let locked = true;
    const slot = await open_slot([api_provider("a")], () =>
      locked ? Promise.reject(new Error(LOCKED)) : Promise.resolve("••••wxyz"),
    );
    slot.click("Edit");
    locked = false;
    slot.type(slot.key_input(), "invented-key-wxyz");
    slot.click("Set");
    await settle();
    expect(slot.target.querySelector('[role="alert"]')).toBeNull();
    expect(slot.key_input().placeholder).toContain("••••wxyz");
  });

  it("reads the hint again for a provider that is added with a used ID", async () => {
    let stored: string | null = "••••wxyz";
    const slot = await open_slot([api_provider("a")], () =>
      Promise.resolve(stored),
    );
    slot.click("Remove");
    await settle();
    stored = null;
    slot.set_providers([api_provider("a")]);
    await settle();
    slot.click("Edit");
    expect(slot.key_input().placeholder).toBe(
      "Stored in OS keychain; env var is fallback",
    );
  });

  it("reads the hint of a provider that appears after the field opens", async () => {
    const slot = await open_slot([], () => Promise.resolve("••••wxyz"));
    slot.set_providers([api_provider("late")]);
    await settle();
    slot.click("Edit");
    expect(slot.key_input().placeholder).toContain("••••wxyz");
  });
});
