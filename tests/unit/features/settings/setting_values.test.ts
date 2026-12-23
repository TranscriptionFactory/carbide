import { describe, expect, it } from "vitest";
import {
  DEFAULT_EDITOR_SETTINGS,
  type EditorSettings,
} from "$lib/shared/types/editor_settings";
import { find_setting } from "$lib/features/settings/domain/settings_catalog";
import {
  is_setting_enabled,
  setting_disabled_hint,
  setting_notice,
  setting_options,
  slider_display_value,
  slider_stored_value,
} from "$lib/features/settings/domain/setting_values";
import type { SettingControl } from "$lib/features/settings/domain/settings_schema";
import { make_provider } from "../../helpers/assistant_fixtures";

function setting(id: string) {
  const found = find_setting(id);
  if (!found) throw new Error(`No catalog entry: ${id}`);
  return found;
}

function control_of<K extends SettingControl["kind"]>(id: string, kind: K) {
  const control = setting(id).control;
  if (control.kind !== kind) {
    throw new Error(`${id} is a ${control.kind}, not a ${kind}`);
  }
  return control as Extract<SettingControl, { kind: K }>;
}

function with_settings(overrides: Partial<EditorSettings>): EditorSettings {
  return { ...DEFAULT_EDITOR_SETTINGS, ...overrides };
}

describe("slider values", () => {
  it("shows a stored similarity fraction as a percentage and stores it back", () => {
    const control = control_of("semantic_similarity_threshold", "slider");

    expect(slider_display_value(control, 0.35)).toBeCloseTo(35);
    expect(slider_stored_value(control, 35)).toBeCloseTo(0.35);
  });

  it("keeps one decimal for line heights", () => {
    const control = control_of("terminal_line_height", "slider");

    expect(slider_stored_value(control, 1.3000000000000003)).toBe(1.3);
  });

  it("stores whole numbers for pixel sliders", () => {
    const control = control_of("document_epub_max_inline_size", "slider");

    expect(slider_stored_value(control, 720.4)).toBe(720);
  });
});

describe("select options", () => {
  it("shows the missing-link notice threshold as a percentage of the stored fraction", () => {
    const control = control_of("ambient_missing_link_min_score", "select");

    expect(setting_options(control, DEFAULT_EDITOR_SETTINGS)).toEqual([
      { value: 0.5, label: "50%" },
      { value: 0.6, label: "60%" },
      { value: 0.7, label: "70%" },
      { value: 0.8, label: "80%" },
    ]);
  });

  it("offers every stored default as one of its options", () => {
    const control = control_of("ai_rag_context_token_budget", "select");
    const values = setting_options(control, DEFAULT_EDITOR_SETTINGS).map(
      (option) => option.value,
    );

    expect(values).toContain(
      DEFAULT_EDITOR_SETTINGS.ai_rag_context_token_budget,
    );
  });

  it("lists configured AI providers after Auto for the default provider", () => {
    const control = control_of("ai_default_provider_id", "select");
    const options = setting_options(control, DEFAULT_EDITOR_SETTINGS);

    expect(options[0]).toEqual({ value: "auto", label: "Auto" });
    expect(options.slice(1).map((option) => option.value)).toEqual(
      DEFAULT_EDITOR_SETTINGS.ai_providers.map((provider) => provider.id),
    );
  });

  it("offers IWE only CLI providers that answer on stdout", () => {
    const control = control_of("iwe_ai_provider_id", "select");
    const settings = with_settings({
      ai_providers: [
        make_provider({ id: "stdout_cli" }),
        make_provider({
          id: "file_cli",
          transport: {
            kind: "cli",
            command: "tool",
            args: ["--out", "{output_file}"],
          },
        }),
        make_provider({
          id: "api",
          transport: { kind: "api", base_url: "http://localhost:11434" },
        }),
      ],
    });

    expect(
      setting_options(control, settings).map((option) => option.value),
    ).toEqual(["auto", "stdout_cli"]);
  });
});

describe("conditional settings", () => {
  it.each([
    ["autosave_delay_ms", { autosave_enabled: false }, /Autosave/],
    [
      "git_autocommit_interval_minutes",
      { git_autocommit_mode: "on_save" },
      /Every N Minutes/,
    ],
    ["file_tree_blurb_position", { file_tree_show_blurb: false }, /Blurb/],
    [
      "document_epub_max_column_count",
      { document_epub_flow: "scrolled" },
      /Paginated/,
    ],
    ["ai_default_provider_id", { ai_enabled: false }, /Enable AI/],
    [
      "unattended_trigger_folder",
      { unattended_runs_enabled: false },
      /Unattended Runs/,
    ],
    ["iwe_ai_provider_id", { markdown_lsp_provider: "marksman" }, /IWE/],
  ] as const)("%s is disabled with a reason", (id, overrides, reason) => {
    const settings = with_settings(overrides);

    expect(is_setting_enabled(setting(id), settings)).toBe(false);
    expect(setting_disabled_hint(setting(id), settings)).toMatch(reason);
  });

  it("names the right switch for the shared AI context settings", () => {
    const entry = setting("ai_vault_context_similar_limit");

    expect(
      setting_disabled_hint(entry, with_settings({ ai_enabled: false })),
    ).toMatch(/Enable AI/);
    expect(
      setting_disabled_hint(
        entry,
        with_settings({
          ai_enabled: true,
          ai_vault_context_enabled: false,
          ai_inline_vault_context: false,
        }),
      ),
    ).toMatch(/Vault Context for Inline AI/);
  });

  it("gives no hint while the setting is available", () => {
    const settings = with_settings({ autosave_enabled: true });

    expect(is_setting_enabled(setting("autosave_delay_ms"), settings)).toBe(
      true,
    );
    expect(setting_disabled_hint(setting("autosave_delay_ms"), settings)).toBe(
      null,
    );
  });
});

describe("IWE transform provider notice", () => {
  const api = make_provider({
    id: "api",
    name: "My API",
    transport: { kind: "api", base_url: "http://localhost:1/v1" },
  });
  const cli = make_provider({ id: "cli", name: "My CLI" });
  const base = {
    ai_enabled: true,
    markdown_lsp_provider: "iwes" as const,
    ai_providers: [api, cli],
    ai_default_provider_id: "api",
  };

  it("says that the transforms are off with an API default provider", () => {
    const settings = with_settings({ ...base, iwe_ai_provider_id: "auto" });
    const entry = setting("iwe_ai_provider_id");

    expect(setting_notice(entry, settings)).toMatch(/off: My API is an API/);
    expect(is_setting_enabled(entry, settings)).toBe(true);
  });

  it.each([
    ["a CLI provider is selected", { iwe_ai_provider_id: "cli" }],
    ["the default is a CLI provider", { ai_default_provider_id: "cli" }],
    ["AI is off", { ai_enabled: false }],
    ["the server is not IWE", { markdown_lsp_provider: "marksman" as const }],
  ])("gives no notice when %s", (_, overrides) => {
    const settings = with_settings({
      ...base,
      iwe_ai_provider_id: "auto",
      ...overrides,
    });
    expect(setting_notice(setting("iwe_ai_provider_id"), settings)).toBeNull();
  });
});
