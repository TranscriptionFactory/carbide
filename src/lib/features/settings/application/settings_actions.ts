import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import {
  find_setting,
  is_settings_group_id,
  resolve_settings_category,
} from "$lib/features/settings/domain/settings_catalog";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { reconcile_workspace } from "$lib/app/orchestration/workspace_reconcile";
import { DEFAULT_HOTKEYS } from "$lib/features/hotkey";
import { SETTINGS_TAB_ID, SETTINGS_TAB_TITLE } from "$lib/features/tab";
import type {
  EditorSettings,
  SettingsCategory,
} from "$lib/shared/types/editor_settings";

export function register_settings_actions(input: ActionRegistrationInput) {
  const { registry, stores, services } = input;
  let settings_open_revision = 0;
  let last_active_category: SettingsCategory = "general";
  const draft_key_owner_ids = new Set<string>();

  function arrays_equal(a: string[], b: string[]) {
    if (a.length !== b.length) {
      return false;
    }
    return a.every((value, index) => value === b[index]);
  }

  function editor_settings_equal(a: EditorSettings, b: EditorSettings) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function resolve_open_target(value: unknown): {
    category: SettingsCategory;
    focus_setting_id: string | null;
  } {
    if (typeof value !== "string") {
      return { category: last_active_category, focus_setting_id: null };
    }
    if (is_settings_group_id(value)) {
      return { category: value, focus_setting_id: null };
    }
    const setting = find_setting(value);
    if (setting) return { category: setting.group, focus_setting_id: value };
    return {
      category: resolve_settings_category(value) ?? last_active_category,
      focus_setting_id: null,
    };
  }

  function build_hotkey_draft(overrides: typeof stores.ui.hotkey_overrides) {
    const draft_overrides = [...overrides];
    const draft_config = services.hotkey.merge_config(
      DEFAULT_HOTKEYS,
      draft_overrides,
    );
    return {
      draft_overrides,
      draft_config,
    };
  }

  function seed_settings_draft(
    target: { category: SettingsCategory; focus_setting_id: string | null },
    settings_snapshot: EditorSettings,
  ) {
    const { draft_overrides, draft_config } = build_hotkey_draft(
      stores.ui.hotkey_overrides,
    );
    stores.ui.settings_dialog = {
      draft_loaded: true,
      current_settings: settings_snapshot,
      persisted_settings: settings_snapshot,
      git_remote_url: stores.git.remote_url ?? "",
      persisted_git_remote_url: stores.git.remote_url ?? "",
      has_unsaved_changes: false,
      active_category: target.category,
      focus_setting_id: target.focus_setting_id,
      hotkey_draft_overrides: draft_overrides,
      hotkey_draft_config: draft_config,
      all_folder_paths: [],
    };
  }

  function show_open_target(target: {
    category: SettingsCategory;
    focus_setting_id: string | null;
  }) {
    stores.ui.settings_dialog = {
      ...stores.ui.settings_dialog,
      active_category: target.category,
      focus_setting_id: target.focus_setting_id,
    };
  }

  function provider_ids(settings: EditorSettings): string[] {
    return settings.ai_providers.map((provider) => provider.id);
  }

  async function delete_api_key(provider_id: string) {
    try {
      await services.ai.delete_api_key(provider_id);
    } catch (error) {
      toast_error(
        `The API key of "${provider_id}" can still be in the keychain`,
        error,
      );
    }
  }

  function delete_unused_api_keys(kept_ids: string[]) {
    for (const id of [...draft_key_owner_ids]) {
      if (kept_ids.includes(id)) continue;
      draft_key_owner_ids.delete(id);
      void delete_api_key(id);
    }
  }

  function remember_key_owners(settings: EditorSettings) {
    for (const { id, transport } of settings.ai_providers) {
      if (transport.kind === "api") draft_key_owner_ids.add(id);
    }
  }

  function discard_settings_draft() {
    last_active_category = stores.ui.settings_dialog.active_category;
    const persisted_settings = stores.ui.settings_dialog.persisted_settings;
    stores.ui.set_editor_settings(persisted_settings);
    delete_unused_api_keys(provider_ids(persisted_settings));

    const { draft_overrides, draft_config } = build_hotkey_draft(
      stores.ui.hotkey_overrides,
    );
    stores.ui.settings_dialog = {
      ...stores.ui.settings_dialog,
      draft_loaded: false,
      current_settings: persisted_settings,
      git_remote_url: stores.ui.settings_dialog.persisted_git_remote_url,
      has_unsaved_changes: false,
      hotkey_draft_overrides: draft_overrides,
      hotkey_draft_config: draft_config,
    };
  }

  async function persist_hotkey_draft() {
    const draft_overrides = stores.ui.settings_dialog.hotkey_draft_overrides;
    await services.hotkey.save_hotkey_overrides(draft_overrides);
    stores.ui.hotkey_overrides = draft_overrides;

    const config = services.hotkey.merge_config(
      DEFAULT_HOTKEYS,
      draft_overrides,
    );
    stores.ui.set_hotkeys_config(config);
    stores.ui.settings_dialog = {
      ...stores.ui.settings_dialog,
      hotkey_draft_config: config,
    };
  }

  registry.register({
    id: ACTION_IDS.settings_open,
    label: "Open Settings",
    execute: async (arg: unknown) => {
      services.note.keep_unsaved_open_note();
      stores.tab.open_settings_tab(SETTINGS_TAB_ID, SETTINGS_TAB_TITLE);
      if (stores.ui.settings_dialog.draft_loaded) {
        if (typeof arg === "string") show_open_target(resolve_open_target(arg));
        return;
      }

      const target = resolve_open_target(arg);
      const open_revision = ++settings_open_revision;
      const settings_snapshot = { ...stores.ui.editor_settings };
      seed_settings_draft(target, settings_snapshot);

      const result = await services.settings.load_settings(
        stores.ui.editor_settings,
      );
      if (open_revision !== settings_open_revision) {
        return;
      }
      if (!stores.ui.settings_dialog.draft_loaded) {
        return;
      }
      if (result.status === "success") {
        stores.ui.settings_dialog = {
          ...stores.ui.settings_dialog,
          current_settings: result.settings,
          persisted_settings: result.settings,
          git_remote_url: stores.git.remote_url ?? "",
          persisted_git_remote_url: stores.git.remote_url ?? "",
          has_unsaved_changes: false,
        };
        stores.ui.set_editor_settings(result.settings);
      }

      const vault_id = stores.vault.vault?.id;
      if (vault_id) {
        services.note
          .list_all_folders(vault_id)
          .then((folders) => {
            if (open_revision !== settings_open_revision) return;
            if (!stores.ui.settings_dialog.draft_loaded) return;
            stores.ui.settings_dialog = {
              ...stores.ui.settings_dialog,
              all_folder_paths: folders,
            };
          })
          .catch(() => {});
      }
    },
  });

  registry.register({
    id: ACTION_IDS.settings_close,
    label: "Discard Settings Draft",
    execute: () => {
      if (stores.op.is_pending("settings.save")) {
        return;
      }
      settings_open_revision += 1;
      discard_settings_draft();
      void registry.execute(ACTION_IDS.theme_revert);
      services.settings.reset_load_operation();
      services.settings.reset_save_operation();
    },
  });

  registry.register({
    id: ACTION_IDS.settings_update,
    label: "Update Settings",
    execute: (settings: unknown) => {
      const editor_settings = settings as EditorSettings;
      remember_key_owners(editor_settings);
      stores.ui.settings_dialog = {
        ...stores.ui.settings_dialog,
        current_settings: editor_settings,
        has_unsaved_changes: !editor_settings_equal(
          editor_settings,
          stores.ui.settings_dialog.persisted_settings,
        ),
      };
    },
  });

  registry.register({
    id: ACTION_IDS.settings_save,
    label: "Save Settings",
    execute: async () => {
      const settings = stores.ui.settings_dialog.current_settings;
      const persisted_settings = stores.ui.settings_dialog.persisted_settings;
      const next_remote_url = stores.ui.settings_dialog.git_remote_url.trim();
      const persisted_remote_url =
        stores.ui.settings_dialog.persisted_git_remote_url.trim();
      const ignored_folders_changed = !arrays_equal(
        settings.ignored_folders,
        persisted_settings.ignored_folders,
      );
      const show_hidden_files_changed =
        settings.show_hidden_files !== persisted_settings.show_hidden_files;
      const semantic_graph_changed =
        settings.semantic_similarity_threshold !==
          persisted_settings.semantic_similarity_threshold ||
        settings.semantic_graph_edges_per_note !==
          persisted_settings.semantic_graph_edges_per_note;
      const embedding_model_changed =
        settings.embedding_model_id !== persisted_settings.embedding_model_id;
      const embedding_scope_changed =
        settings.embedding_scope !== persisted_settings.embedding_scope;
      remember_key_owners(persisted_settings);
      const result = await services.settings.save_settings(settings);

      if (result.status === "success") {
        delete_unused_api_keys([
          ...provider_ids(settings),
          ...provider_ids(stores.ui.settings_dialog.current_settings),
        ]);
        stores.ui.set_editor_settings(settings);
        stores.ui.settings_dialog = {
          ...stores.ui.settings_dialog,
          persisted_settings: settings,
          has_unsaved_changes: false,
        };
        if (ignored_folders_changed || show_hidden_files_changed) {
          await reconcile_workspace(
            registry,
            {
              refresh_tree: true,
              sync_index: stores.vault.is_vault_mode,
            },
            {
              workspace_reconcile: input.workspace_reconcile,
              is_vault_mode: stores.vault.is_vault_mode,
            },
          );
        }
        if (semantic_graph_changed) {
          stores.graph.set_semantic_edges([]);
        }
        if (embedding_model_changed || embedding_scope_changed) {
          // embed_sync loads the new model; the backend's model-version check
          // then clears stale vectors and re-embeds, keeping the catalog promise.
          // A scope change runs the same pass, whose sweep drops out-of-scope
          // vectors and embeds the newly eligible rows.
          void registry.execute(ACTION_IDS.vault_update_embeddings);
        }
      }

      if (next_remote_url !== persisted_remote_url) {
        if (next_remote_url === "") {
          toast.error("Clearing the git remote URL is not supported yet");
        } else if (!stores.git.enabled) {
          toast.error(
            "Initialize Git for this vault before configuring a remote",
          );
        } else {
          const remote_result =
            await services.git.set_remote_url(next_remote_url);
          if (remote_result.success) {
            stores.ui.settings_dialog = {
              ...stores.ui.settings_dialog,
              git_remote_url: next_remote_url,
              persisted_git_remote_url: next_remote_url,
            };
          } else {
            toast_error(
              "Could not update the Git remote URL",
              remote_result.error ?? "The remote URL was not accepted",
            );
          }
        }
      }

      await persist_hotkey_draft();
      await registry.execute(ACTION_IDS.theme_save);
    },
  });
}
