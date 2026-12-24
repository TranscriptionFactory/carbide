import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { SIDEBAR_VIEWS } from "$lib/app";
import type {
  GitConflictVersion,
  GitDiff,
  GitRemoteResult,
} from "$lib/features/git/types/git";
import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import { close_removed_note } from "$lib/features/tab";
import { as_note_path } from "$lib/shared/types/ids";

import type { CanvasService, CanvasStore } from "$lib/features/canvas";
import type { DocumentStore } from "$lib/features/document";

type CommitSelectionPayload = {
  hash: string;
  short_hash: string;
};

type CommitRestorePayload = {
  hash: string;
};

function parse_commit_selection_payload(
  payload: unknown,
): CommitSelectionPayload {
  const record = (payload ?? {}) as Record<string, unknown>;
  return {
    hash: typeof record.hash === "string" ? record.hash : "",
    short_hash: typeof record.short_hash === "string" ? record.short_hash : "",
  };
}

function parse_commit_restore_payload(payload: unknown): CommitRestorePayload {
  const record = (payload ?? {}) as Record<string, unknown>;
  return {
    hash: typeof record.hash === "string" ? record.hash : "",
  };
}

function parse_file_path_payload(payload: unknown): string | null {
  const record = (payload ?? {}) as Record<string, unknown>;
  return typeof record.file_path === "string" ? record.file_path : null;
}

function parse_conflict_version(payload: unknown): GitConflictVersion | null {
  const { version } = (payload ?? {}) as Record<string, unknown>;
  return version === "mine" || version === "theirs" ? version : null;
}

function describe_discard(paths: string[]): string {
  const only = paths[0];
  if (paths.length === 1 && only !== undefined) {
    return `Discarded changes to ${only}`;
  }
  return `Discarded changes to ${String(paths.length)} files`;
}

export function register_git_actions(
  input: ActionRegistrationInput & {
    canvas_service: Pick<CanvasService, "restore_board_version">;
    canvas_store: CanvasStore;
    document_store: DocumentStore;
  },
) {
  const { registry, stores, services } = input;
  const history_page_size = 20;

  let board_history: { tab_id: string; base: string; vault_id: string } | null =
    null;
  let selection = 0;

  function watch_vault(): () => boolean {
    const vault_id = stores.vault.active_vault_id;
    return () => stores.vault.active_vault_id === vault_id;
  }

  function open_version_history_dialog(tab_id: unknown) {
    const active =
      typeof tab_id === "string"
        ? stores.tab.tabs.find((tab) => tab.id === tab_id)
        : stores.tab.focused_tab;
    const board_tab =
      active?.kind === "document" && active.file_type === "canvas"
        ? active
        : null;
    if ((tab_id && !board_tab) || (board_tab && !stores.git.enabled))
      return undefined;
    const state = board_tab && input.canvas_store.get_state(board_tab.id);
    const note_path = board_tab
      ? as_note_path(board_tab.file_path)
      : (stores.editor.open_note?.meta.path ?? null);
    if (
      stores.ui.version_history_dialog.open &&
      stores.ui.version_history_dialog.note_path === note_path
    ) {
      return note_path;
    }
    selection++;
    stores.git.clear_history();
    board_history = state?.board
      ? {
          tab_id: state.tab_id,
          vault_id: state.vault_id,
          base: state.board.base,
        }
      : null;
    stores.ui.version_history_dialog = {
      open: true,
      note_path,
    };
    return note_path;
  }

  function should_skip_loading_version_history(note_path: string | null) {
    return (
      stores.ui.version_history_dialog.open &&
      stores.ui.version_history_dialog.note_path === note_path &&
      (stores.git.is_loading_history ||
        ((note_path !== null || stores.git.history_limit > 0) &&
          stores.git.history_note_path === note_path))
    );
  }

  function close_version_history_dialog() {
    selection++;
    board_history = null;
    stores.ui.version_history_dialog = {
      open: false,
      note_path: null,
    };
    stores.git.clear_history();
  }

  function open_checkpoint_dialog() {
    stores.ui.checkpoint_dialog = {
      open: true,
      description: "",
    };
  }

  function close_checkpoint_dialog() {
    stores.ui.checkpoint_dialog = {
      open: false,
      description: "",
    };
  }

  function open_add_remote_dialog() {
    stores.git.set_error(null);
    stores.ui.add_remote_dialog = {
      open: true,
      url: stores.ui.add_remote_dialog.url,
    };
  }

  function close_add_remote_dialog() {
    stores.git.set_error(null);
    stores.ui.add_remote_dialog = {
      open: false,
      url: "",
    };
  }

  function close_diff_viewer_dialog() {
    stores.ui.diff_viewer_dialog = {
      open: false,
      file_path: null,
    };
    stores.git.clear_working_diff();
  }

  function open_discard_dialog(paths: string[]) {
    stores.ui.discard_changes_dialog = { open: true, paths };
  }

  function close_discard_dialog() {
    stores.ui.discard_changes_dialog = { open: false, paths: [] };
  }

  // Discard can delete a never-committed file outright, so a path that no longer
  // exists must lose its tab rather than be reopened.
  async function resync_open_note(path: string) {
    const note_path = as_note_path(path);
    const is_open =
      stores.editor.open_note?.meta.path === note_path ||
      stores.tab.find_tab_by_path(note_path) !== null;
    if (!is_open) return;

    stores.tab.invalidate_cache_by_path(note_path);
    services.editor.close_buffer(note_path);
    const result = await services.note.open_note(note_path, false, {
      force_reload: true,
      cleanup_if_missing: true,
    });
    if (result.status === "not_found") {
      await close_removed_note(input, note_path);
    }
  }

  function show_unfinished_pull(
    options: { id?: string | number; description?: string } = {},
  ) {
    const has_conflicts = stores.git.conflict_count > 0;
    toast.error(
      has_conflicts
        ? "The pull has conflicts"
        : "The last pull is not finished",
      {
        ...options,
        action: {
          label: has_conflicts ? "Show conflicts" : "Open Source Control",
          onClick: () => {
            void registry.execute(ACTION_IDS.git_show_conflicts);
          },
        },
      },
    );
  }

  function report_failed_pull(
    title: string,
    result: GitRemoteResult,
    toast_id: string | number,
    is_same_vault: () => boolean,
  ) {
    if (!is_same_vault() || !stores.git.needs_resolution) {
      toast_error(title, result.error, { id: toast_id });
      return;
    }
    show_unfinished_pull({ id: toast_id, description: result.error ?? "" });
  }

  // The pull can end outside the app, so the status is read again before the
  // action refuses.
  async function is_stopped_by_unfinished_pull(): Promise<boolean> {
    if (stores.git.can_pull_and_push || !stores.git.needs_resolution) {
      return false;
    }
    const is_same_vault = watch_vault();
    await services.git.refresh_status();
    if (!is_same_vault()) return true;
    if (!stores.git.needs_resolution) return false;
    show_unfinished_pull();
    return true;
  }

  function has_unsaved_edits(path: string): boolean {
    const note_path = as_note_path(path);
    const open_note = stores.editor.open_note;
    return (
      (open_note?.meta.path === note_path && open_note.is_dirty) ||
      stores.tab.find_tab_by_path(note_path)?.is_dirty === true
    );
  }

  async function keep_version(path: string, version: GitConflictVersion) {
    const is_same_vault = watch_vault();
    const result = await services.git.resolve_conflict(path, version);
    if (result.status === "failed") {
      toast_error("Couldn't resolve the conflict", result.error);
      return;
    }
    if (!is_same_vault()) return;
    await resync_open_note(path);
  }

  function ask_to_drop_unsaved_text(path: string, version: GitConflictVersion) {
    const is_same_vault = watch_vault();
    toast.warning(`${path} has unsaved text`, {
      description:
        "To keep that text, save the file, then use Mark resolved. If you keep one version, the text is lost.",
      action: {
        label: `Discard and keep ${version}`,
        onClick: () => {
          if (is_same_vault()) void keep_version(path, version);
        },
      },
    });
  }

  // The visual editor can rewrite marker lines on save. A clean conflicted note
  // that is open in it changes mode with no flush, because a flush serializes it.
  // Only the primary pane has a source mode.
  async function show_source_mode(path: string) {
    stores.tab.set_active_pane("primary");
    if (stores.editor.editor_mode === "source") return;
    if (stores.editor.editor_mode === "read_only") {
      services.editor.set_editable(true);
      stores.editor.set_editor_mode("source");
      return;
    }
    const open_note = stores.editor.open_note;
    if (open_note && (open_note.meta.path !== path || open_note.is_dirty)) {
      await registry.execute(ACTION_IDS.editor_toggle_mode);
      return;
    }
    stores.editor.set_editor_mode("source");
  }

  async function load_file_content_at_commit(
    note_path: typeof stores.ui.version_history_dialog.note_path,
    commit_hash: string,
  ): Promise<string | null> {
    if (!note_path) {
      return null;
    }
    try {
      return await services.git.get_file_at_commit(note_path, commit_hash);
    } catch {
      return null;
    }
  }

  async function resolve_selected_commit_content(
    commit_hash: string,
    note_path: typeof stores.ui.version_history_dialog.note_path,
  ): Promise<{ selected_diff: GitDiff | null; file_content: string | null }> {
    const parent_hash = `${commit_hash}~1`;
    const loaded_diff = await services.git.get_diff(
      parent_hash,
      commit_hash,
      note_path,
    );

    const has_diff =
      loaded_diff.hunks.length > 0 ||
      loaded_diff.additions > 0 ||
      loaded_diff.deletions > 0;
    if (has_diff) {
      return {
        selected_diff: loaded_diff,
        file_content: null,
      };
    }

    const file_content = await load_file_content_at_commit(
      note_path,
      commit_hash,
    );
    return {
      selected_diff: null,
      file_content,
    };
  }

  registry.register({
    id: ACTION_IDS.git_check_repo,
    label: "Check Git Repository",
    execute: async () => {
      await services.git.check_repo();
    },
  });

  registry.register({
    id: ACTION_IDS.git_init,
    label: "Initialize Git Repository",
    execute: async () => {
      const result = await services.git.init_repo();
      if (result.status === "already_repo") {
        toast.info("Git repository is already initialized");
        return;
      }
      if (result.status === "initialized") {
        toast.success("Git repository initialized");
        return;
      }
      toast_error("Couldn't initialize the git repository", result.error);
    },
  });

  registry.register({
    id: ACTION_IDS.git_refresh_status,
    label: "Refresh Git Status",
    execute: async () => {
      await services.git.refresh_status();
    },
  });

  registry.register({
    id: ACTION_IDS.git_commit_all,
    label: "Commit All Changes",
    execute: async () => {
      const status = stores.git;
      if (!status.is_dirty) return;
      await services.git.commit_all();
    },
  });

  registry.register({
    id: ACTION_IDS.git_open_history,
    label: "Open Version History",
    execute: async (tab_id: unknown) => {
      const note_path = open_version_history_dialog(tab_id);
      if (note_path === undefined) return;
      if (should_skip_loading_version_history(note_path)) {
        return;
      }
      await services.git.load_history(note_path, history_page_size);
    },
  });

  registry.register({
    id: ACTION_IDS.git_open_history_at_commit,
    label: "Open Version History at Commit",
    execute: async (payload: unknown) => {
      const commit = parse_commit_selection_payload(payload);
      if (!commit.hash) {
        return;
      }
      await registry.execute(ACTION_IDS.git_open_history);
      await registry.execute(ACTION_IDS.git_select_commit, commit);
    },
  });

  registry.register({
    id: ACTION_IDS.git_load_more_history,
    label: "Load More Version History",
    execute: async () => {
      await services.git.load_more_history(
        stores.ui.version_history_dialog.note_path,
        history_page_size,
      );
    },
  });

  registry.register({
    id: ACTION_IDS.git_close_history,
    label: "Close Version History",
    execute: () => {
      close_version_history_dialog();
    },
  });

  registry.register({
    id: ACTION_IDS.git_select_commit,
    label: "Select Commit",
    execute: async (payload: unknown) => {
      const commit = parse_commit_selection_payload(payload);
      if (!commit.hash) {
        return;
      }

      const note_path = stores.ui.version_history_dialog.note_path;
      const request = ++selection;
      const is_same_vault = watch_vault();
      stores.git.set_loading_diff(true);
      const matching = stores.git.history.find((c) => c.hash === commit.hash);

      const preview = async () => ({
        selected_diff: null,
        file_content: await load_file_content_at_commit(note_path, commit.hash),
      });
      const { selected_diff, file_content } = note_path?.endsWith(".canvas")
        ? await preview()
        : await resolve_selected_commit_content(commit.hash, note_path).catch(
            preview,
          );
      if (
        selection === request &&
        is_same_vault() &&
        stores.ui.version_history_dialog.note_path === note_path
      ) {
        stores.git.set_selected_commit(
          matching ?? null,
          selected_diff,
          file_content,
        );
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_restore_version,
    label: "Restore Version",
    execute: async (payload: unknown) => {
      const commit = parse_commit_restore_payload(payload);
      if (!commit.hash) {
        return;
      }
      const note_path = stores.ui.version_history_dialog.note_path;
      if (!note_path) return;
      if (note_path.endsWith(".canvas")) {
        const target = board_history;
        const state = target && input.canvas_store.get_state(target.tab_id);
        if (
          !target ||
          target.vault_id !== stores.vault.vault?.id ||
          state?.file_path !== note_path ||
          state.is_dirty ||
          input.canvas_store.watches(target.vault_id, note_path) ||
          state.board?.base !== target.base ||
          input.document_store.get_viewer_state(target.tab_id)?.source_view ||
          input.document_store.get_content_state(target.tab_id)?.is_dirty
        ) {
          toast.error(
            "Open the latest saved board in Canvas view and reopen its versions before restoring.",
          );
          return;
        }
        try {
          await input.canvas_service.restore_board_version(
            target.tab_id,
            target.base,
            () =>
              services.git.restore_version(note_path, commit.hash, target.base),
          );
          close_version_history_dialog();
        } catch (error) {
          toast_error("Could not restore board", error);
        }
        return;
      }
      const is_same_vault = watch_vault();
      await services.git.restore_version(note_path, commit.hash);
      if (!is_same_vault()) return;

      stores.tab.invalidate_cache_by_path(note_path);
      services.editor.close_buffer(note_path);

      await services.note.open_note(note_path, false, {
        force_reload: true,
      });

      close_version_history_dialog();
    },
  });

  registry.register({
    id: ACTION_IDS.git_open_checkpoint,
    label: "Create Checkpoint",
    execute: () => {
      open_checkpoint_dialog();
    },
  });

  registry.register({
    id: ACTION_IDS.git_update_checkpoint_description,
    label: "Update Checkpoint Description",
    execute: (description: unknown) => {
      stores.ui.checkpoint_dialog.description = String(description);
    },
  });

  registry.register({
    id: ACTION_IDS.git_confirm_checkpoint,
    label: "Confirm Checkpoint",
    execute: async () => {
      const description = stores.ui.checkpoint_dialog.description.trim();
      if (!description) return;
      close_checkpoint_dialog();
      const is_same_vault = watch_vault();
      const toast_id = toast.loading("Creating checkpoint commit...");
      const result = await services.git.create_checkpoint(description);
      if (result.status === "created") {
        if ("warning" in result && result.warning) {
          toast.warning("Checkpoint created, but tag creation failed", {
            id: toast_id,
          });
          return;
        }
        toast.success("Checkpoint created", { id: toast_id });
        return;
      }
      if (result.status === "no_repo") {
        toast.error("No git repository found", {
          id: toast_id,
          action: {
            label: "Initialize",
            onClick: () => {
              if (is_same_vault()) void registry.execute(ACTION_IDS.git_init);
            },
          },
        });
        return;
      }
      if (result.status === "skipped") {
        toast.info("No changes to checkpoint", { id: toast_id });
        return;
      }
      toast_error("Couldn't create a checkpoint", result.error, {
        id: toast_id,
      });
    },
  });

  registry.register({
    id: ACTION_IDS.git_cancel_checkpoint,
    label: "Cancel Checkpoint",
    execute: () => {
      close_checkpoint_dialog();
    },
  });

  registry.register({
    id: ACTION_IDS.git_push,
    label: "Git Push",
    execute: async () => {
      if (await is_stopped_by_unfinished_pull()) return;
      const toast_id = toast.loading("Pushing...");
      const result = await services.git.push();
      if (result.success) {
        toast.success(result.message ?? "Pushed successfully", {
          id: toast_id,
        });
      } else {
        toast_error("Couldn't push", result.error, { id: toast_id });
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_fetch,
    label: "Git Fetch",
    execute: async () => {
      const toast_id = toast.loading("Fetching...");
      const result = await services.git.fetch_remote();
      if (result.success) {
        toast.success(result.message ?? "Fetched successfully", {
          id: toast_id,
        });
      } else {
        toast_error("Couldn't fetch", result.error, { id: toast_id });
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_pull,
    label: "Git Pull",
    execute: async () => {
      if (await is_stopped_by_unfinished_pull()) return;
      const is_same_vault = watch_vault();
      const toast_id = toast.loading("Pulling...");
      const result = await services.git.pull(
        stores.ui.editor_settings.git_pull_strategy,
      );
      if (result.success) {
        toast.success(result.message ?? "Pulled successfully", {
          id: toast_id,
        });
      } else {
        report_failed_pull("Couldn't pull", result, toast_id, is_same_vault);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_sync,
    label: "Git Sync",
    execute: async () => {
      const is_same_vault = watch_vault();
      const toast_id = toast.loading("Syncing...");
      const result = await services.git.sync(
        stores.ui.editor_settings.git_pull_strategy,
      );
      if (result.success) {
        toast.success("Synced successfully", { id: toast_id });
      } else {
        report_failed_pull("Couldn't sync", result, toast_id, is_same_vault);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_show_conflicts,
    label: "Show Git Conflicts",
    execute: () => {
      stores.ui.show_view(SIDEBAR_VIEWS.source_control);
    },
  });

  registry.register({
    id: ACTION_IDS.git_open_conflict,
    label: "Open Conflicted File",
    execute: async (payload: unknown) => {
      const path = parse_file_path_payload(payload);
      if (!path) return;
      if (path.endsWith(".md")) await show_source_mode(path);
      await registry.execute(ACTION_IDS.note_open, { note_path: path });
    },
  });

  registry.register({
    id: ACTION_IDS.git_resolve_conflict,
    label: "Keep One Version of a Conflicted File",
    execute: async (payload: unknown) => {
      const path = parse_file_path_payload(payload);
      const version = parse_conflict_version(payload);
      if (!path || !version) return;
      if (has_unsaved_edits(path)) {
        ask_to_drop_unsaved_text(path, version);
        return;
      }
      await keep_version(path, version);
    },
  });

  registry.register({
    id: ACTION_IDS.git_mark_resolved,
    label: "Mark Conflicted File as Resolved",
    execute: async (payload: unknown) => {
      const path = parse_file_path_payload(payload);
      if (!path) return;
      if (has_unsaved_edits(path)) {
        toast.error("Save the file before you mark it as resolved");
        return;
      }
      const result = await services.git.mark_resolved(path);
      if (result.status === "failed") {
        toast_error("Couldn't mark the file as resolved", result.error);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_finish_pull,
    label: "Finish Git Pull",
    execute: async () => {
      const toast_id = toast.loading("Finishing the pull...");
      const result = await services.git.finish_pull();
      if (result.status === "failed") {
        toast_error("Couldn't finish the pull", result.error, { id: toast_id });
        return;
      }
      toast.success("Pull finished", { id: toast_id });
    },
  });

  registry.register({
    id: ACTION_IDS.git_cancel_pull,
    label: "Cancel Git Pull",
    execute: async () => {
      const toast_id = toast.loading("Canceling the pull...");
      const result = await services.git.cancel_pull();
      if (result.status === "failed") {
        toast_error("Couldn't cancel the pull", result.error, { id: toast_id });
        return;
      }
      toast.success("Pull canceled", { id: toast_id });
    },
  });

  registry.register({
    id: ACTION_IDS.git_add_remote,
    label: "Add Git Remote",
    execute: () => {
      if (stores.git.has_remote) {
        toast.info("A git remote is already configured");
        return;
      }
      open_add_remote_dialog();
    },
  });

  registry.register({
    id: ACTION_IDS.git_update_remote_url,
    label: "Update Git Remote URL",
    execute: (url: unknown) => {
      stores.ui.add_remote_dialog.url = String(url);
    },
  });

  registry.register({
    id: ACTION_IDS.git_confirm_add_remote,
    label: "Confirm Add Git Remote",
    execute: async () => {
      const url = stores.ui.add_remote_dialog.url.trim();
      if (!url) {
        return;
      }
      const is_same_vault = watch_vault();
      const toast_id = toast.loading("Adding remote...");
      const result = await services.git.add_remote(url);
      if (result.success) {
        if (is_same_vault()) close_add_remote_dialog();
        toast.success(result.message ?? "Remote added", { id: toast_id });
      } else {
        toast_error("Couldn't add the remote", result.error, { id: toast_id });
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_cancel_add_remote,
    label: "Cancel Add Git Remote",
    execute: () => {
      close_add_remote_dialog();
    },
  });

  registry.register({
    id: ACTION_IDS.git_stage_file,
    label: "Stage File",
    execute: (path: unknown) => {
      if (typeof path === "string") {
        stores.git.stage_file(path);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_unstage_file,
    label: "Unstage File",
    execute: (path: unknown) => {
      if (typeof path === "string") {
        stores.git.unstage_file(path);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_toggle_stage,
    label: "Toggle Stage File",
    execute: (path: unknown) => {
      if (typeof path === "string") {
        stores.git.toggle_stage(path);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_stage_all,
    label: "Stage All Files",
    execute: () => {
      stores.git.stage_all();
    },
  });

  registry.register({
    id: ACTION_IDS.git_unstage_all,
    label: "Unstage All Files",
    execute: () => {
      stores.git.unstage_all();
    },
  });

  registry.register({
    id: ACTION_IDS.git_commit_staged,
    label: "Commit Staged Files",
    execute: async (payload: unknown) => {
      const record = (payload ?? {}) as Record<string, unknown>;
      const message =
        typeof record.message === "string" ? record.message.trim() : "";
      if (!message) return;

      const staged = Array.from(stores.git.staged_paths);
      if (staged.length === 0) return;

      const toast_id = toast.loading("Committing staged files...");
      const result = await services.git.commit_staged(message, staged);
      if (result.status === "committed") {
        toast.success("Committed successfully", { id: toast_id });
      } else if (result.status === "skipped") {
        toast.info("Nothing to commit", { id: toast_id });
      } else if (result.status === "failed") {
        toast_error("Couldn't commit", result.error, { id: toast_id });
      } else {
        toast.error("No git repository found", { id: toast_id });
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_open_diff,
    label: "View File Diff",
    execute: async (payload: unknown) => {
      const file_path = parse_file_path_payload(payload);
      if (!file_path) return;

      stores.ui.diff_viewer_dialog = { open: true, file_path };
      stores.git.is_loading_working_diff = true;
      const is_same_vault = watch_vault();
      const is_current = () =>
        is_same_vault() && stores.ui.diff_viewer_dialog.file_path === file_path;

      try {
        const diff = await services.git.get_working_diff(file_path);
        if (!is_current()) return;
        stores.git.set_working_diff(diff);
      } catch {
        if (!is_current()) return;
        stores.git.set_working_diff(null);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.git_close_diff,
    label: "Close File Diff",
    execute: () => {
      close_diff_viewer_dialog();
    },
  });

  registry.register({
    id: ACTION_IDS.git_request_discard,
    label: "Discard File Changes",
    execute: (payload: unknown) => {
      const file_path = parse_file_path_payload(payload);
      if (!file_path) return;
      open_discard_dialog([file_path]);
    },
  });

  registry.register({
    id: ACTION_IDS.git_request_discard_all,
    label: "Discard All Changes",
    execute: () => {
      const paths = stores.git.unstaged_files.map((file) => file.path);
      if (paths.length === 0) return;
      open_discard_dialog(paths);
    },
  });

  registry.register({
    id: ACTION_IDS.git_cancel_discard,
    label: "Cancel Discard Changes",
    execute: () => {
      close_discard_dialog();
    },
  });

  registry.register({
    id: ACTION_IDS.git_confirm_discard,
    label: "Confirm Discard Changes",
    execute: async () => {
      const paths = [...stores.ui.discard_changes_dialog.paths];
      if (paths.length === 0) return;

      const only = paths[0];
      const is_same_vault = watch_vault();
      const toast_id = toast.loading("Discarding changes...");
      const result =
        paths.length === 1 && only !== undefined
          ? await services.git.discard_file(only)
          : await services.git.discard_all(paths);
      if (is_same_vault()) close_discard_dialog();

      if (result.status === "failed") {
        toast_error("Couldn't discard changes", result.error, { id: toast_id });
        return;
      }

      for (const path of result.paths) {
        if (!is_same_vault()) break;
        await resync_open_note(path);
      }
      if (
        is_same_vault() &&
        stores.ui.diff_viewer_dialog.file_path !== null &&
        result.paths.includes(stores.ui.diff_viewer_dialog.file_path)
      ) {
        close_diff_viewer_dialog();
      }
      toast.success(describe_discard(result.paths), { id: toast_id });
    },
  });
}
