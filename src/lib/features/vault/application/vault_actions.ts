import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { set_load_state, set_pagination } from "$lib/features/folder";
import { save_dirty_tab, type PersistedTabState } from "$lib/features/tab";
import { is_unavailable_vault_error } from "$lib/features/vault/domain/vault_errors";
import { PAGE_SIZE } from "$lib/shared/constants/pagination";
import type { EditorSettings } from "$lib/shared/types/editor_settings";
import type { VaultId, VaultPath } from "$lib/shared/types/ids";
import type { VaultOpenResult } from "$lib/features/vault/types/vault_service_result";
import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import { note_name_from_path } from "$lib/shared/utils/path";
import { announce } from "$lib/shared/a11y/live_announcer.svelte";

async function apply_opened_vault(
  input: ActionRegistrationInput,
  editor_settings: EditorSettings,
  root_total_count: number,
  open_tabs?: PersistedTabState,
) {
  // Not awaited: the discard is synchronous, and the tabs of the old vault must
  // not stay open for one more tick.
  if (input.stores.ui.settings_dialog.draft_loaded) {
    void input.registry.execute(ACTION_IDS.settings_close);
  }
  input.stores.git.reset();
  input.stores.tab.reset();
  input.stores.editor.clear_open_note();
  input.stores.outline.clear();
  input.stores.parsed_note_cache.clear();
  input.stores.ui.reset_for_new_vault();
  input.stores.ui.set_editor_settings(editor_settings);
  input.stores.ui.change_vault = {
    open: false,
    confirm_discard_open: false,
    is_loading: false,
    error: null,
  };

  set_load_state(input, "", "loaded", null);
  set_pagination(input, "", {
    loaded_count: Math.min(PAGE_SIZE, root_total_count),
    total_count: root_total_count,
    load_state: "idle",
    error_message: null,
  });

  if (input.stores.vault.is_vault_mode) {
    void input.registry.execute(ACTION_IDS.git_check_repo);
  }

  const persisted = open_tabs ?? (await input.services.tab.load_tabs());
  if (persisted && persisted.tabs.length > 0) {
    const failure = await input.services.tab.restore_tabs(persisted);
    if (failure) {
      toast_error(
        `Couldn't open ${note_name_from_path(failure.note_path)}`,
        failure.error,
      );
    }
  }
}

export function register_vault_actions(input: ActionRegistrationInput) {
  const { registry, stores, services } = input;
  let change_vault_request_revision = 0;
  let pending_discard_confirm_change: (() => Promise<void>) | null = null;
  let reopen_change_dialog_on_cancel = true;

  const fail_save_and_change = (error: string) => {
    stores.ui.change_vault = {
      ...stores.ui.change_vault,
      is_loading: false,
      error,
      confirm_discard_open: true,
    };
  };

  const has_unsaved_editor_changes = (): boolean =>
    stores.editor.open_note?.is_dirty === true ||
    stores.tab.get_dirty_tabs().length > 0;

  const clear_discard_confirm_state = () => {
    pending_discard_confirm_change = null;
    stores.ui.change_vault = {
      ...stores.ui.change_vault,
      confirm_discard_open: false,
      error: null,
    };
  };

  const run_with_unsaved_confirm = async (
    run_change: () => Promise<void>,
    { reopen_on_cancel = true }: { reopen_on_cancel?: boolean } = {},
  ) => {
    if (!has_unsaved_editor_changes()) {
      await run_change();
      return;
    }

    pending_discard_confirm_change = run_change;
    reopen_change_dialog_on_cancel = reopen_on_cancel;
    stores.ui.change_vault = {
      ...stores.ui.change_vault,
      open: false,
      confirm_discard_open: true,
      error: null,
    };
  };

  const show_change_error = (title: string, error: string) => {
    stores.ui.change_vault = {
      ...stores.ui.change_vault,
      is_loading: false,
      error,
    };
    const is_error_visible =
      stores.vault.vault === null || stores.ui.change_vault.open;
    if (!is_error_visible) {
      toast_error(title, error);
    }
  };

  const handle_open_result = async (
    request_revision: number,
    result:
      | Awaited<ReturnType<typeof services.vault.change_vault_by_id>>
      | Awaited<ReturnType<typeof services.vault.select_pinned_vault_by_slot>>,
    attempted_vault_id?: VaultId,
  ) => {
    if (request_revision !== change_vault_request_revision) {
      return;
    }
    if (result.status === "opened") {
      await apply_opened_vault(
        input,
        result.editor_settings,
        result.root_total_count,
      );
      if (
        stores.vault.is_vault_mode &&
        result.editor_settings.show_vault_dashboard_on_open
      ) {
        await registry.execute(ACTION_IDS.ui_open_vault_dashboard);
      }
      return;
    }
    if (result.status === "stale") {
      return;
    }
    if (result.status === "skipped" || result.status === "cancelled") {
      stores.ui.change_vault = {
        ...stores.ui.change_vault,
        is_loading: false,
        error: null,
      };
      services.vault.reset_change_operation();
      return;
    }

    show_change_error("Couldn't open the vault", result.error);

    if (attempted_vault_id && is_unavailable_vault_error(result.error)) {
      stores.vault.set_vault_availability(attempted_vault_id, false);
    }
  };

  registry.register({
    id: ACTION_IDS.vault_request_change,
    label: "Request Change Vault",
    execute: () => {
      stores.ui.change_vault = {
        ...stores.ui.change_vault,
        open: true,
        error: null,
      };
    },
  });

  registry.register({
    id: ACTION_IDS.vault_close_change,
    label: "Close Change Vault Dialog",
    execute: () => {
      clear_discard_confirm_state();
      stores.ui.change_vault = {
        ...stores.ui.change_vault,
        open: false,
        error: null,
      };
      services.vault.reset_change_operation();
    },
  });

  const leave_vault_for = async <T>(open: () => Promise<T>): Promise<T> => {
    if (stores.vault.is_vault_mode) await services.tab.save_tabs();
    return open();
  };

  const start_change = (): number => {
    stores.ui.change_vault = {
      ...stores.ui.change_vault,
      is_loading: true,
      error: null,
    };
    return ++change_vault_request_revision;
  };

  const pick_folder = async (
    request_revision: number,
  ): Promise<VaultPath | null> => {
    stores.ui.set_system_dialog_open(true);
    const path_result = await services.vault.choose_vault_path();
    stores.ui.set_system_dialog_open(false);

    if (request_revision !== change_vault_request_revision) {
      return null;
    }
    if (path_result.status === "cancelled") {
      stores.ui.change_vault = {
        ...stores.ui.change_vault,
        is_loading: false,
      };
      services.vault.reset_change_operation();
      return null;
    }
    if (path_result.status === "failed") {
      show_change_error("Couldn't choose a folder", path_result.error);
      return null;
    }
    return path_result.path;
  };

  const ask_how_to_open = (path: VaultPath) => {
    stores.ui.change_vault = { ...stores.ui.change_vault, is_loading: false };
    stores.ui.folder_open_choice = { path };
  };

  const answer_folder_choice = async (
    open: (path: VaultPath) => Promise<VaultOpenResult>,
  ) => {
    const choice = stores.ui.folder_open_choice;
    if (!choice) return;
    stores.ui.folder_open_choice = null;
    const request_revision = start_change();
    await handle_open_result(
      request_revision,
      await leave_vault_for(() => open(choice.path)),
    );
  };

  registry.register({
    id: ACTION_IDS.vault_choose,
    label: "Choose Vault",
    execute: async () => {
      await run_with_unsaved_confirm(async () => {
        const request_revision = start_change();
        const path = await pick_folder(request_revision);
        if (!path) return;

        const check = await services.vault.is_vault_folder(path);
        if (request_revision !== change_vault_request_revision) return;
        if (check.status === "failed") {
          show_change_error("Couldn't open the folder", check.error);
          return;
        }
        if (!check.is_vault) {
          ask_how_to_open(path);
          return;
        }

        await handle_open_result(
          request_revision,
          await leave_vault_for(() =>
            services.vault.change_folder_by_path(path),
          ),
        );
      });
    },
  });

  registry.register({
    id: ACTION_IDS.vault_create,
    label: "Create Vault",
    execute: async () => {
      await run_with_unsaved_confirm(async () => {
        const request_revision = start_change();
        const path = await pick_folder(request_revision);
        if (!path) return;
        await handle_open_result(
          request_revision,
          await leave_vault_for(() =>
            services.vault.change_vault_by_path(path),
          ),
        );
      });
    },
  });

  registry.register({
    id: ACTION_IDS.vault_use_folder_as_vault,
    label: "Use Folder as a Vault",
    execute: () =>
      answer_folder_choice((path) => services.vault.change_vault_by_path(path)),
  });

  registry.register({
    id: ACTION_IDS.vault_browse_folder,
    label: "Browse Folder",
    execute: () =>
      answer_folder_choice((path) =>
        services.vault.change_folder_by_path(path),
      ),
  });

  registry.register({
    id: ACTION_IDS.vault_cancel_folder_choice,
    label: "Cancel Folder Choice",
    execute: () => {
      stores.ui.folder_open_choice = null;
      services.vault.reset_change_operation();
    },
  });

  registry.register({
    id: ACTION_IDS.vault_approve_links,
    label: "Open Vault With Links",
    when: () => stores.vault.link_question !== null,
    execute: () => {
      services.vault.answer_link_question(true);
    },
  });

  registry.register({
    id: ACTION_IDS.vault_refuse_links,
    label: "Cancel Vault With Links",
    when: () => stores.vault.link_question !== null,
    execute: () => {
      services.vault.answer_link_question(false);
    },
  });

  registry.register({
    id: ACTION_IDS.vault_select,
    label: "Select Vault",
    execute: async (vault_id: unknown) => {
      const selected_vault_id = vault_id as Parameters<
        typeof services.vault.change_vault_by_id
      >[0];
      await run_with_unsaved_confirm(async () => {
        const request_revision = start_change();
        const result = await leave_vault_for(() =>
          services.vault.change_vault_by_id(selected_vault_id),
        );
        await handle_open_result(request_revision, result, selected_vault_id);
      });
    },
  });

  registry.register({
    id: ACTION_IDS.vault_select_pinned_slot,
    label: "Select Pinned Vault Slot",
    execute: async (slot: unknown) => {
      if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 0) {
        return;
      }

      await run_with_unsaved_confirm(async () => {
        const request_revision = start_change();
        const result = await leave_vault_for(() =>
          services.vault.select_pinned_vault_by_slot(slot),
        );
        await handle_open_result(request_revision, result);
      });
    },
  });

  registry.register({
    id: ACTION_IDS.vault_confirm_save_change,
    label: "Confirm Save and Change Vault",
    execute: async () => {
      const run_change = pending_discard_confirm_change;
      if (!run_change) {
        clear_discard_confirm_state();
        return;
      }

      stores.ui.change_vault = {
        ...stores.ui.change_vault,
        is_loading: true,
        error: null,
      };

      services.editor.flush();

      if (stores.editor.open_note?.is_dirty) {
        const active_save = await services.note.save_note(
          null,
          true,
          "primary",
        );
        if (active_save.status !== "saved") {
          const error =
            active_save.status === "failed"
              ? active_save.error
              : "Could not save current note before switching vault.";
          fail_save_and_change(error);
          return;
        }
      }

      for (const tab of stores.tab.get_dirty_tabs()) {
        const result = await save_dirty_tab(input, tab.id);
        if (result !== "saved") {
          fail_save_and_change(
            `Could not save "${tab.title}" before switching vault (${result}).`,
          );
          return;
        }
      }

      clear_discard_confirm_state();
      await run_change();
    },
  });

  registry.register({
    id: ACTION_IDS.vault_confirm_discard_change,
    label: "Confirm Discard and Change Vault",
    execute: async () => {
      const run_change = pending_discard_confirm_change;
      clear_discard_confirm_state();
      if (!run_change) {
        return;
      }
      await run_change();
    },
  });

  registry.register({
    id: ACTION_IDS.vault_cancel_discard_change,
    label: "Cancel Discard and Change Vault",
    execute: () => {
      clear_discard_confirm_state();
      stores.ui.change_vault = {
        ...stores.ui.change_vault,
        open: reopen_change_dialog_on_cancel,
        is_loading: false,
        error: null,
      };
    },
  });

  registry.register({
    id: ACTION_IDS.vault_remove_from_registry,
    label: "Remove Vault From Registry",
    execute: async (vault_id: unknown) => {
      if (typeof vault_id !== "string") {
        return;
      }
      const result = await services.vault.remove_vault_from_registry(
        vault_id as VaultId,
      );
      if (result.status === "failed") {
        toast_error("Couldn't remove the vault from the list", result.error);
      } else {
        stores.vault.vault_git_cache.delete(vault_id as VaultId);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.vault_toggle_pin,
    label: "Toggle Vault Pin",
    execute: async (vault_id: unknown) => {
      if (typeof vault_id !== "string") {
        return;
      }
      const result = await services.vault.toggle_vault_pin(vault_id as VaultId);
      if (result.status === "failed") {
        toast_error("Couldn't change the vault pin", result.error);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.vault_open_switcher,
    label: "Quick Switch Vault",
    execute: () => registry.execute(ACTION_IDS.vault_request_change),
  });

  registry.register({
    id: ACTION_IDS.vault_fetch_git_info_for_list,
    label: "Fetch Git Info for Vault List",
    execute: async () => {
      const vaults = stores.vault.recent_vaults;
      await Promise.all(
        vaults.map(async (vault) => {
          if (stores.vault.vault_git_cache.has(vault.id)) return;
          const info = await services.git.get_git_info_for_path(vault.path);
          if (info) {
            stores.vault.set_vault_git_info(vault.id, info);
          }
        }),
      );
    },
  });

  const promote = async () => {
    const open_tabs = services.tab.capture_tabs();
    const result = await services.vault.promote_current_to_vault();
    stores.ui.change_vault = { ...stores.ui.change_vault, is_loading: false };
    if (result.status === "opened") {
      await apply_opened_vault(
        input,
        result.editor_settings,
        result.root_total_count,
        open_tabs,
      );
    } else if (result.status === "failed") {
      toast_error("Couldn't promote the folder to a vault", result.error);
    }
  };

  registry.register({
    id: ACTION_IDS.vault_promote,
    label: "Promote to Vault",
    when: () => stores.vault.vault !== null && !stores.vault.is_vault_mode,
    execute: () =>
      run_with_unsaved_confirm(promote, { reopen_on_cancel: false }),
  });

  registry.register({
    id: ACTION_IDS.vault_sync_index,
    label: "Sync Vault Index",
    when: () => stores.vault.is_vault_mode,
    execute: async () => {
      const result = await services.vault.sync_index();
      if (result.status === "failed") {
        toast_error("Couldn't sync the vault index", result.error);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.vault_sync_index_paths,
    label: "Sync Index Paths",
    when: () => stores.vault.is_vault_mode,
    execute: async (...args: unknown[]) => {
      const params = args[0] as
        | { changed_paths?: string[]; removed_paths?: string[] }
        | undefined;
      const changed = params?.changed_paths ?? [];
      const removed = params?.removed_paths ?? [];
      if (changed.length === 0 && removed.length === 0) return;
      await services.vault.sync_index_paths(changed, removed);
    },
  });

  registry.register({
    id: ACTION_IDS.vault_reindex,
    label: "Reindex Vault",
    when: () => stores.vault.is_vault_mode,
    execute: async () => {
      const result = await services.vault.rebuild_index();
      if (result.status === "skipped") {
        toast.info("Indexing already in progress");
      } else if (result.status === "failed") {
        toast_error("Couldn't rebuild the vault index", result.error);
      } else {
        toast.success("Vault index rebuilt");
      }
    },
  });

  registry.register({
    id: ACTION_IDS.vault_update_embeddings,
    label: "Update Embeddings",
    when: () => stores.vault.is_vault_mode,
    execute: async () => {
      if (
        stores.op.is_pending("vault.rebuild_embeddings") ||
        stores.search.embedding_progress.status === "embedding"
      ) {
        toast.info("Embedding update already in progress");
        return;
      }
      toast.info("Updating embeddings…");
      await services.search.update_embeddings();
    },
  });

  registry.register({
    id: ACTION_IDS.vault_rebuild_embeddings,
    label: "Rebuild All Embeddings",
    when: () => stores.vault.is_vault_mode,
    execute: async () => {
      if (
        stores.op.is_pending("vault.rebuild_embeddings") ||
        stores.search.embedding_progress.status === "embedding"
      ) {
        toast.info("Embedding rebuild already in progress");
        return;
      }
      toast.info("Rebuilding embeddings…");
      const result = await services.vault.rebuild_embeddings();
      if (result.status === "skipped") {
        toast.info("Embedding rebuild already in progress");
      } else if (result.status === "failed") {
        toast_error("Couldn't rebuild the embedding index", result.error);
      } else {
        toast.success("Embedding index rebuild complete");
        announce("Embedding index rebuild complete");
      }
    },
  });
}
