import { describe, expect, it } from "vitest";
import {
  find_setting,
  is_vault_scoped,
  resolve_settings_category,
  search_settings_catalog,
  setting_location,
} from "$lib/features/settings/domain/settings_catalog";
import { SearchService } from "$lib/features/search/application/search_service";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { create_mock_search_port } from "../../helpers/mock_ports";

function hit_ids(query: string): string[] {
  return search_settings_catalog(query).map((hit) => hit.setting.id);
}

function location_of(query: string, id: string): string | undefined {
  const hit = search_settings_catalog(query).find(
    (candidate) => candidate.setting.id === id,
  );
  return hit ? setting_location(hit.setting) : undefined;
}

describe("settings search finds a setting wherever it lives", () => {
  it("returns nothing for an empty query", () => {
    expect(hit_ids("")).toEqual([]);
    expect(hit_ids("   ")).toEqual([]);
  });

  it.each([
    ["autosave", "autosave_enabled", "General ▸ Saving"],
    ["autosave", "autosave_delay_ms", "General ▸ Saving"],
    ["format on save", "lint_format_on_save", "General ▸ Saving"],
    ["max tabs", "max_open_tabs", "General ▸ Tabs"],
    ["menu bar", "close_to_tray", "General ▸ Startup & window"],
    ["dashboard", "show_vault_dashboard_on_open", "General ▸ Startup & window"],
    ["vim", "vim_nav_enabled", "Keyboard ▸ Navigation"],
    ["link hover", "native_link_hover_enabled", "Editor ▸ Links"],
    ["diagnostics", "diagnostics_display_enabled", "Editor ▸ Writing aids"],
    ["citation", "reference_citation_style", "Links & Search ▸ References"],
    ["rebuild embeddings", "rebuild_embeddings", "Links & Search ▸ Embeddings"],
    ["epub", "document_epub_flow", "Files & Documents ▸ EPUB reader"],
    ["layout", "layout_preset", "Appearance ▸ Layout"],
    ["unattended", "unattended_runs_enabled", "AI ▸ Agent"],
    ["memory folder", "memory_folder", "AI ▸ Agent"],
    [
      "subfolder",
      "daily_note_subfolder_format",
      "Files & Documents ▸ Daily notes",
    ],
    ["remote url", "git_remote_url", "Git ▸ Remote"],
    ["shortcuts", "hotkeys", "Keyboard ▸ Shortcuts"],
  ])("%s finds %s under %s", (query, id, location) => {
    expect(hit_ids(query)).toContain(id);
    expect(location_of(query, id)).toBe(location);
  });

  it("ranks the autosave settings first for 'autosave'", () => {
    expect(hit_ids("autosave").slice(0, 2).sort()).toEqual([
      "autosave_delay_ms",
      "autosave_enabled",
    ]);
  });

  it("matches on the group name, so 'terminal' lists the terminal settings", () => {
    const ids = hit_ids("terminal");

    expect(ids).toContain("terminal_font_size_px");
    expect(ids).toContain("terminal_shell_path");
  });

  it("tells the near-duplicate similarity settings apart by label", () => {
    const labels = search_settings_catalog("minimum similarity").map(
      (hit) => hit.setting.label,
    );

    expect(labels).toContain("Suggestion Minimum Similarity");
    expect(labels).toContain("Notice Minimum Similarity");
  });
});

describe("settings scope", () => {
  it.each([
    ["autosave_enabled", false],
    ["terminal_font_size_px", false],
    ["attachment_folder", true],
    ["ambient_notices_enabled", true],
    ["git_remote_url", true],
    ["smart_link_rules", true],
    ["hotkeys", false],
  ])("%s vault-scoped: %s", (id, expected) => {
    const setting = find_setting(id);

    expect(setting).toBeDefined();
    expect(setting && is_vault_scoped(setting)).toBe(expected);
  });
});

describe("category ids", () => {
  it.each([
    ["general", "general"],
    ["tools", "tools"],
    ["theme", "appearance"],
    ["sidebar", "appearance"],
    ["documents", "files"],
    ["graph", "links"],
    ["semantic", "links"],
    ["mcp", "ai"],
    ["storage", "tools"],
    ["toolchain", "tools"],
    ["hotkeys", "keyboard"],
  ])("resolves %s to the %s group", (value, group) => {
    expect(resolve_settings_category(value)).toBe(group);
  });

  it("rejects an unknown category", () => {
    expect(resolve_settings_category("vault")).toBeNull();
  });
});

describe("omnibar settings search", () => {
  const service = new SearchService(
    create_mock_search_port(),
    new VaultStore(),
    new OpStore(),
    () => 0,
  );

  it("hands the omnibar the setting id and its new location", () => {
    const item = service
      .search_settings("autosave")
      .find(
        (candidate) =>
          candidate.kind === "setting" &&
          candidate.setting.key === "autosave_enabled",
      );

    expect(item).toMatchObject({
      kind: "setting",
      setting: {
        key: "autosave_enabled",
        label: "Autosave",
        category: "General ▸ Saving",
      },
    });
  });
});
