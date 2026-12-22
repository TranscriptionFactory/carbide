/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SettingEntry } from "$lib/features/settings/domain/settings_schema";
import AiProvidersSlot from "$lib/features/settings/ui/slots/ai_providers_slot.svelte";
import {
  BUILTIN_PROVIDER_PRESETS,
  type AiCliTransport,
  type AiProviderConfig,
} from "$lib/shared/types/ai_provider_config";
import {
  DEFAULT_EDITOR_SETTINGS,
  type EditorSettings,
} from "$lib/shared/types/editor_settings";
import edited_claude from "../../../fixtures/ai/edited_claude_provider.json";
import { flushSync, mount, unmount } from "../../helpers/svelte_client_runtime";
import { create_replaceable_props } from "../../helpers/reactive_props.svelte";

const SETTING = { label: "Providers", description: "CLI" } as SettingEntry;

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
    setting: SETTING,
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

  const field = (label: string) =>
    [...target.querySelectorAll("span")]
      .find((s) => s.textContent.trim() === label)
      ?.parentElement?.querySelector("input") ?? null;

  return {
    field,
    type(label: string, value: string) {
      const input = field(label);
      if (!input) throw new Error(`no field ${label}`);
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();
    },
    provider: () => form.props.editor_settings.ai_providers[0],
    transport: () =>
      form.props.editor_settings.ai_providers[0]?.transport as AiCliTransport,
  };
}

describe("args fields of a CLI provider", () => {
  it("shows and edits the list that a streaming provider runs", () => {
    const editor = open_editor(preset("opencode"));

    editor.type("Text run args", "run --agent plan");

    expect(editor.transport().stream_args).toEqual(["run", "--agent", "plan"]);
    expect(editor.transport().args).toEqual(["run"]);
    expect(editor.field("Text run args")?.value).toBe("run --agent plan");
  });

  it("keeps the empty value that turns off the Claude tools", () => {
    const claude = preset("claude");
    const editor = open_editor(claude);
    const shown = editor.field("Text run args")?.value ?? "";

    expect(shown.endsWith('--tools ""')).toBe(true);
    editor.type("Text run args", `--model opus ${shown}`);

    expect(editor.transport().stream_args).toEqual([
      "--model",
      "opus",
      ...((claude.transport as AiCliTransport).stream_args ?? []),
    ]);
  });

  it("edits the only list of a provider that does not stream", () => {
    const editor = open_editor(preset("codex"));

    editor.type("Args", "exec -m o3 -");

    expect(editor.transport().args).toEqual(["exec", "-m", "o3", "-"]);
    expect(editor.transport().stream_args).toBeUndefined();
    expect(editor.field("One-shot args")).toBeNull();
  });

  it("edits the one-shot list of a streaming provider on its own", () => {
    const editor = open_editor(preset("claude"));
    const streaming = editor.transport().stream_args;

    editor.type("One-shot args", "-p --output-format json");

    expect(editor.transport().args).toEqual(["-p", "--output-format", "json"]);
    expect(editor.transport().stream_args).toEqual(streaming);
  });

  it("does not rewrite the text while a quoted argument is typed", () => {
    const editor = open_editor(preset("opencode"));
    const typed = 'run --title "my note"';

    for (let end = 1; end <= typed.length; end += 1) {
      const prefix = typed.slice(0, end);
      editor.type("Text run args", prefix);
      expect(editor.field("Text run args")?.value).toBe(prefix);
    }
    expect(editor.transport().stream_args).toEqual([
      "run",
      "--title",
      "my note",
    ]);
  });

  // src-tauri/tests/ai_cli_model.rs builds a command line from the same file.
  it("saves the edited provider in the shape that Rust reads", () => {
    const editor = open_editor(preset("claude"));

    editor.type("Text run args", '-p --effort high --tools ""');
    editor.type("One-shot args", "-p --effort low");
    editor.type("Model", "opus");

    expect(JSON.parse(JSON.stringify(editor.provider()))).toEqual(
      edited_claude,
    );
  });
});
