import { beforeEach, describe, expect, it, vi } from "vitest";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { WorkspaceReconcile } from "$lib/app/orchestration/workspace_reconcile";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { SETTINGS_TAB_ID } from "$lib/features/tab/domain/settings_tab";
import { register_settings_actions } from "$lib/features/settings";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import { toast } from "$lib/shared/ui/toast";
import { as_vault_id, as_vault_path } from "$lib/shared/types/ids";
import {
  DEFAULT_EDITOR_SETTINGS,
  type EditorSettings,
} from "$lib/shared/types/editor_settings";

function create_harness(
  options: { workspace_reconcile?: WorkspaceReconcile } = {},
) {
  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    op: new OpStore(),
    git: new GitStore(),
    vault: new VaultStore(),
    tab: new TabStore(),
  };

  const services = {
    settings: {
      load_settings: vi.fn().mockResolvedValue({
        status: "success",
        settings: { ...DEFAULT_EDITOR_SETTINGS },
      }),
      save_settings: vi.fn().mockResolvedValue({ status: "success" }),
      reset_load_operation: vi.fn(),
      reset_save_operation: vi.fn(),
    },
    note: {
      list_all_folders: vi.fn().mockResolvedValue([]),
      keep_unsaved_open_note: vi.fn(),
    },
    hotkey: {
      save_hotkey_overrides: vi.fn().mockResolvedValue(undefined),
      merge_config: vi.fn(() => ({ bindings: [] })),
    },
    ai: {
      delete_api_key: vi.fn().mockResolvedValue(undefined),
    },
    git: {
      set_remote_url: vi.fn().mockResolvedValue({ success: true }),
    },
  };

  register_settings_actions({
    registry,
    workspace_reconcile: options.workspace_reconcile,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  } as never);

  for (const id of [
    ACTION_IDS.theme_revert,
    ACTION_IDS.theme_save,
    ACTION_IDS.folder_refresh_tree,
    ACTION_IDS.vault_sync_index,
  ]) {
    registry.register({
      id,
      label: id,
      execute: vi.fn(),
    });
  }

  stores.ui.editor_settings = { ...DEFAULT_EDITOR_SETTINGS };
  stores.ui.settings_dialog = {
    ...stores.ui.settings_dialog,
    current_settings: { ...DEFAULT_EDITOR_SETTINGS },
    persisted_settings: { ...DEFAULT_EDITOR_SETTINGS },
    hotkey_draft_overrides: [],
    hotkey_draft_config: { bindings: [] },
  };

  return { registry, stores, services };
}

describe("register_settings_actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("keeps settings drafts local until save", async () => {
    const { registry, stores } = create_harness();
    const draft: EditorSettings = {
      ...DEFAULT_EDITOR_SETTINGS,
      autosave_delay_ms: 3500,
    };

    await registry.execute(ACTION_IDS.settings_update, draft);

    expect(stores.ui.settings_dialog.current_settings.autosave_delay_ms).toBe(
      3500,
    );
    expect(stores.ui.editor_settings.autosave_delay_ms).toBe(
      DEFAULT_EDITOR_SETTINGS.autosave_delay_ms,
    );
    expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(true);
  });

  it("clears the draft dirty flag when settings match persisted values", async () => {
    const { registry, stores } = create_harness();

    stores.ui.settings_dialog.has_unsaved_changes = true;

    await registry.execute(ACTION_IDS.settings_update, {
      ...DEFAULT_EDITOR_SETTINGS,
    });

    expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(false);
  });

  it("flips the dirty flag when reordering sidebar_views_config", async () => {
    const { registry, stores } = create_harness();

    const reordered = [
      ...DEFAULT_EDITOR_SETTINGS.sidebar_views_config,
    ].reverse();

    await registry.execute(ACTION_IDS.settings_update, {
      ...DEFAULT_EDITOR_SETTINGS,
      sidebar_views_config: reordered,
    });

    expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(true);
  });

  it("flips the dirty flag when toggling a sidebar view's visibility", async () => {
    const { registry, stores } = create_harness();

    const toggled = DEFAULT_EDITOR_SETTINGS.sidebar_views_config.map((entry) =>
      entry.id === "dashboard" ? { ...entry, visible: true } : entry,
    );

    await registry.execute(ACTION_IDS.settings_update, {
      ...DEFAULT_EDITOR_SETTINGS,
      sidebar_views_config: toggled,
    });

    expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(true);
  });

  it("tracks appearance setting changes in the dirty state", async () => {
    const { registry, stores } = create_harness();

    await registry.execute(ACTION_IDS.settings_update, {
      ...DEFAULT_EDITOR_SETTINGS,
      editor_link_underline_style: "wavy",
    });

    expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(true);

    await registry.execute(ACTION_IDS.settings_update, {
      ...DEFAULT_EDITOR_SETTINGS,
    });

    expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(false);
  });

  it("applies draft settings to live settings on save", async () => {
    const { registry, stores, services } = create_harness();
    const draft: EditorSettings = {
      ...DEFAULT_EDITOR_SETTINGS,
      terminal_font_size_px: 16,
    };

    await registry.execute(ACTION_IDS.settings_update, draft);
    await registry.execute(ACTION_IDS.settings_save);

    expect(services.settings.save_settings).toHaveBeenCalledWith(draft);
    expect(stores.ui.editor_settings.terminal_font_size_px).toBe(16);
    expect(
      stores.ui.settings_dialog.persisted_settings.terminal_font_size_px,
    ).toBe(16);
    expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(false);
  });

  describe("the Settings tab", () => {
    it("opens one Settings tab and loads a fresh draft", async () => {
      const { registry, stores, services } = create_harness();

      await registry.execute(ACTION_IDS.settings_open);

      expect(stores.tab.tabs.map((t) => t.id)).toEqual([SETTINGS_TAB_ID]);
      expect(stores.tab.active_tab_id).toBe(SETTINGS_TAB_ID);
      expect(stores.ui.settings_dialog.draft_loaded).toBe(true);
      expect(services.settings.load_settings).toHaveBeenCalledTimes(1);
    });

    it("focuses the open tab and keeps its draft when opened again", async () => {
      const { registry, stores, services } = create_harness();
      await registry.execute(ACTION_IDS.settings_open);
      const draft = { ...DEFAULT_EDITOR_SETTINGS, autosave_delay_ms: 4321 };
      await registry.execute(ACTION_IDS.settings_update, draft);
      stores.tab.open_bases_tab("__bases__", "Bases");

      await registry.execute(ACTION_IDS.settings_open);

      expect(stores.tab.active_tab_id).toBe(SETTINGS_TAB_ID);
      expect(stores.tab.tabs.filter((t) => t.kind === "settings")).toHaveLength(
        1,
      );
      expect(stores.ui.settings_dialog.current_settings.autosave_delay_ms).toBe(
        4321,
      );
      expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(true);
      expect(services.settings.load_settings).toHaveBeenCalledTimes(1);
    });

    it("switches the open tab to a requested group and setting", async () => {
      const { registry, stores } = create_harness();
      await registry.execute(ACTION_IDS.settings_open, "terminal");

      await registry.execute(ACTION_IDS.settings_open, "autosave_delay_ms");

      expect(stores.ui.settings_dialog.active_category).toBe("general");
      expect(stores.ui.settings_dialog.focus_setting_id).toBe(
        "autosave_delay_ms",
      );
    });

    it("keeps the current group when the open tab is focused plainly", async () => {
      const { registry, stores } = create_harness();
      await registry.execute(ACTION_IDS.settings_open, "terminal");

      await registry.execute(ACTION_IDS.settings_open);

      expect(stores.ui.settings_dialog.active_category).toBe("terminal");
    });

    it("opens the Keyboard group from the keyboard-shortcuts entry point", async () => {
      const { registry, stores } = create_harness();

      await registry.execute(ACTION_IDS.settings_open, "hotkeys");

      expect(stores.tab.active_tab?.kind).toBe("settings");
      expect(stores.ui.settings_dialog.active_category).toBe("keyboard");
    });

    it("discarding the draft restores persisted values and reverts the theme preview", async () => {
      const { registry, stores } = create_harness();
      const theme_revert = vi.fn();
      registry.register({
        id: ACTION_IDS.theme_revert,
        label: "revert",
        execute: theme_revert,
      });
      await registry.execute(ACTION_IDS.settings_open);
      await registry.execute(ACTION_IDS.settings_update, {
        ...DEFAULT_EDITOR_SETTINGS,
        autosave_delay_ms: 4321,
      });

      await registry.execute(ACTION_IDS.settings_close);

      expect(stores.ui.settings_dialog.draft_loaded).toBe(false);
      expect(stores.ui.settings_dialog.current_settings).toEqual(
        stores.ui.settings_dialog.persisted_settings,
      );
      expect(stores.ui.settings_draft_dirty).toBe(false);
      expect(theme_revert).toHaveBeenCalledTimes(1);
    });
  });

  it("loads all folder paths when settings dialog opens", async () => {
    const { registry, stores, services } = create_harness();

    stores.vault.set_vault({
      id: as_vault_id("vault-a"),
      name: "Vault A",
      path: as_vault_path("/vault/a"),
      created_at: 0,
      mode: "vault",
    });

    services.note.list_all_folders.mockResolvedValue([
      "docs",
      "docs/nested",
      "papers",
      "papers/raw",
    ]);

    await registry.execute(ACTION_IDS.settings_open, "vault");
    await vi.waitFor(() => {
      expect(stores.ui.settings_dialog.all_folder_paths).toEqual([
        "docs",
        "docs/nested",
        "papers",
        "papers/raw",
      ]);
    });
  });

  it("detects changes in settings keys added after initial compare list", async () => {
    const { registry, stores } = create_harness();

    await registry.execute(ACTION_IDS.settings_update, {
      ...DEFAULT_EDITOR_SETTINGS,
      graph_force_link_distance: 999,
    });

    expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(true);
  });

  it("detects changes after a save-then-edit cycle", async () => {
    const { registry, stores } = create_harness();

    await registry.execute(ACTION_IDS.settings_update, {
      ...DEFAULT_EDITOR_SETTINGS,
      terminal_font_size_px: 16,
    });
    await registry.execute(ACTION_IDS.settings_save);
    expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(false);

    await registry.execute(ACTION_IDS.settings_update, {
      ...DEFAULT_EDITOR_SETTINGS,
      terminal_font_size_px: 18,
    });
    expect(stores.ui.settings_dialog.has_unsaved_changes).toBe(true);
  });

  it("remembers the last active category when re-opening settings", async () => {
    const { registry, stores } = create_harness();

    stores.vault.set_vault({
      id: as_vault_id("vault-a"),
      name: "Vault A",
      path: as_vault_path("/vault/a"),
      created_at: 0,
      mode: "vault",
    });

    stores.ui.settings_dialog = {
      ...stores.ui.settings_dialog,
      active_category: "terminal",
    };

    await registry.execute(ACTION_IDS.settings_close);

    await registry.execute(ACTION_IDS.settings_open);

    expect(stores.ui.settings_dialog.active_category).toBe("terminal");
  });

  it("opens on a setting's group and asks the dialog to reveal that setting", async () => {
    const { registry, stores } = create_harness();

    await registry.execute(ACTION_IDS.settings_open, "autosave_delay_ms");

    expect(stores.tab.active_tab?.kind).toBe("settings");
    expect(stores.ui.settings_dialog.active_category).toBe("general");
    expect(stores.ui.settings_dialog.focus_setting_id).toBe(
      "autosave_delay_ms",
    );
  });

  it.each([
    ["toolchain", "tools"],
    ["sidebar", "appearance"],
    ["editor", "editor"],
  ] as const)(
    "opens the %s category on the %s group without revealing a row",
    async (category, group) => {
      const { registry, stores } = create_harness();

      await registry.execute(ACTION_IDS.settings_open, category);

      expect(stores.ui.settings_dialog.active_category).toBe(group);
      expect(stores.ui.settings_dialog.focus_setting_id).toBeNull();
    },
  );

  it("reveals the shortcut list for the legacy hotkeys category", async () => {
    const { registry, stores } = create_harness();

    await registry.execute(ACTION_IDS.settings_open, "hotkeys");

    expect(stores.ui.settings_dialog.active_category).toBe("keyboard");
    expect(stores.ui.settings_dialog.focus_setting_id).toBe("hotkeys");
  });

  it("does not reveal a stale setting when settings are re-opened plainly", async () => {
    const { registry, stores } = create_harness();

    await registry.execute(ACTION_IDS.settings_open, "autosave_delay_ms");
    await registry.execute(ACTION_IDS.settings_close);
    await registry.execute(ACTION_IDS.settings_open);

    expect(stores.ui.settings_dialog.focus_setting_id).toBeNull();
    expect(stores.ui.settings_dialog.active_category).toBe("general");
  });

  it("triggers tree refresh when show_hidden_files changes", async () => {
    const workspace_reconcile = vi.fn().mockResolvedValue(undefined);
    const { registry, stores } = create_harness({ workspace_reconcile });
    const draft: EditorSettings = {
      ...DEFAULT_EDITOR_SETTINGS,
      show_hidden_files: true,
    };

    stores.vault.set_vault({
      id: as_vault_id("vault-a"),
      name: "Vault A",
      path: as_vault_path("/vault/a"),
      created_at: 0,
      mode: "vault",
    });

    await registry.execute(ACTION_IDS.settings_update, draft);
    await registry.execute(ACTION_IDS.settings_save);

    expect(workspace_reconcile).toHaveBeenCalledWith({
      refresh_tree: true,
      sync_index: true,
    });
  });

  it("uses workspace_reconcile for ignored folder saves when available", async () => {
    const workspace_reconcile = vi.fn().mockResolvedValue(undefined);
    const { registry, stores } = create_harness({ workspace_reconcile });
    const draft: EditorSettings = {
      ...DEFAULT_EDITOR_SETTINGS,
      ignored_folders: ["build"],
    };

    stores.vault.set_vault({
      id: as_vault_id("vault-a"),
      name: "Vault A",
      path: as_vault_path("/vault/a"),
      created_at: 0,
      mode: "vault",
    });

    await registry.execute(ACTION_IDS.settings_update, draft);
    await registry.execute(ACTION_IDS.settings_save);

    expect(workspace_reconcile).toHaveBeenCalledWith({
      refresh_tree: true,
      sync_index: true,
    });
  });

  it("triggers an embedding update when the embedding model changes", async () => {
    const { registry } = create_harness();
    const update_embeddings = vi.fn();
    registry.register({
      id: ACTION_IDS.vault_update_embeddings,
      label: "Update Embeddings",
      execute: update_embeddings,
    });
    const draft: EditorSettings = {
      ...DEFAULT_EDITOR_SETTINGS,
      embedding_model_id: "bge-small-en-v1.5",
    };

    await registry.execute(ACTION_IDS.settings_update, draft);
    await registry.execute(ACTION_IDS.settings_save);

    expect(update_embeddings).toHaveBeenCalledTimes(1);
  });

  it("triggers an embedding update when the embedding scope changes", async () => {
    const { registry } = create_harness();
    const update_embeddings = vi.fn();
    registry.register({
      id: ACTION_IDS.vault_update_embeddings,
      label: "Update Embeddings",
      execute: update_embeddings,
    });
    const draft: EditorSettings = {
      ...DEFAULT_EDITOR_SETTINGS,
      embedding_scope: "all",
    };

    await registry.execute(ACTION_IDS.settings_update, draft);
    await registry.execute(ACTION_IDS.settings_save);

    expect(update_embeddings).toHaveBeenCalledTimes(1);
  });

  it("does not trigger an embedding update when the model is unchanged", async () => {
    const { registry } = create_harness();
    const update_embeddings = vi.fn();
    registry.register({
      id: ACTION_IDS.vault_update_embeddings,
      label: "Update Embeddings",
      execute: update_embeddings,
    });
    const draft: EditorSettings = {
      ...DEFAULT_EDITOR_SETTINGS,
      autosave_delay_ms: 3500,
    };

    await registry.execute(ACTION_IDS.settings_update, draft);
    await registry.execute(ACTION_IDS.settings_save);

    expect(update_embeddings).not.toHaveBeenCalled();
  });
});

describe("API keys of removed providers", () => {
  function with_providers(...ids: string[]): EditorSettings {
    const ai_providers: AiProviderConfig[] = ids.map((id) => ({
      id,
      name: id,
      transport: { kind: "api", base_url: "http://localhost:1/v1" },
    }));
    return { ...DEFAULT_EDITOR_SETTINGS, ai_providers };
  }

  function open_with(...ids: string[]) {
    const harness = create_harness();
    const settings = with_providers(...ids);
    harness.stores.ui.settings_dialog = {
      ...harness.stores.ui.settings_dialog,
      draft_loaded: true,
      current_settings: settings,
      persisted_settings: settings,
    };
    const { registry, services } = harness;
    return {
      ...harness,
      edit: (...next: string[]) =>
        registry.execute(ACTION_IDS.settings_update, with_providers(...next)),
      save: () => registry.execute(ACTION_IDS.settings_save),
      discard: () => registry.execute(ACTION_IDS.settings_close),
      deleted: () => services.ai.delete_api_key.mock.calls.flat() as string[],
    };
  }

  it("deletes the key when the removal is saved, and not before", async () => {
    const { edit, save, deleted } = open_with("a", "b");
    await edit("b");
    expect(deleted()).toEqual([]);
    await save();
    expect(deleted()).toEqual(["a"]);
    await save();
    expect(deleted()).toEqual(["a"]);
  });

  it("keeps the key of a provider that is removed and added again before the save", async () => {
    const { edit, save, deleted } = open_with("a");
    await edit();
    await edit("a");
    await save();
    expect(deleted()).toEqual([]);
  });

  it("keeps the key until the last provider with its ID is removed", async () => {
    const { edit, save, deleted } = open_with("a", "a");
    await edit("a");
    await save();
    expect(deleted()).toEqual([]);
    await edit();
    await save();
    expect(deleted()).toEqual(["a"]);
  });

  it("deletes the key of a provider that is added and removed in one draft", async () => {
    const { edit, save, deleted } = open_with("a");
    await edit("a", "new");
    await edit("a");
    await save();
    expect(deleted()).toEqual(["new"]);
  });

  it("keeps each key when the save fails, and deletes it at the next save", async () => {
    const { edit, save, deleted, services } = open_with("a");
    services.settings.save_settings.mockResolvedValueOnce({
      status: "failed",
      error: "disk full",
    });
    await edit();
    await save();
    expect(deleted()).toEqual([]);
    await save();
    expect(deleted()).toEqual(["a"]);
  });

  it("keeps the key of a provider that is added again while the save runs", async () => {
    const { edit, save, deleted, services } = open_with("a");
    let finish = (_result: { status: string }) => {};
    services.settings.save_settings.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    await edit();
    const saving = save();
    await edit("a");
    finish({ status: "success" });
    await saving;
    expect(deleted()).toEqual([]);
  });

  it("deletes only the keys of never saved providers when the draft is discarded", async () => {
    const { edit, discard, deleted } = open_with("a", "b");
    await edit("b", "new");
    await discard();
    expect(deleted()).toEqual(["new"]);
  });

  describe("with a provider that runs a CLI", () => {
    const cli = (id: string): AiProviderConfig => ({
      id,
      name: id,
      transport: { kind: "cli", command: id, args: [] },
    });
    const update = (
      { registry }: ReturnType<typeof open_with>,
      ...ai_providers: AiProviderConfig[]
    ) =>
      registry.execute(ACTION_IDS.settings_update, {
        ...DEFAULT_EDITOR_SETTINGS,
        ai_providers,
      });

    it("deletes no key when that provider is removed", async () => {
      const harness = open_with();
      await update(harness, cli("codex"));
      await harness.save();
      await update(harness);
      await harness.save();
      expect(harness.deleted()).toEqual([]);
    });

    it("deletes no key when that provider is discarded", async () => {
      const harness = open_with();
      await update(harness, cli("codex"));
      await harness.discard();
      expect(harness.deleted()).toEqual([]);
    });

    it("deletes the key of a provider that called an API before", async () => {
      const harness = open_with("a");
      await update(harness, cli("a"));
      await harness.save();
      expect(harness.deleted()).toEqual([]);
      await update(harness);
      await harness.save();
      expect(harness.deleted()).toEqual(["a"]);
    });
  });

  it("tells the user when a key can still be stored", async () => {
    const error = vi.spyOn(toast, "error");
    const { edit, save, services } = open_with("a");
    services.ai.delete_api_key.mockRejectedValue(
      new Error("Keychain unavailable: locked"),
    );
    await edit();
    await save();
    await vi.waitFor(() => {
      expect(error).toHaveBeenCalledWith(
        expect.stringContaining("still be in the keychain"),
        expect.anything(),
      );
    });
  });
});
