import type { VaultPort } from "$lib/features/vault/ports";
import type { NotesPort } from "$lib/features/note";
import type { WorkspaceIndexPort } from "$lib/features/search";
import type { SettingsPort } from "$lib/features/settings";
import type { VaultSettingsPort } from "$lib/features/vault/ports";
import {
  as_vault_id,
  type VaultId,
  type VaultPath,
} from "$lib/shared/types/ids";
import type { Vault } from "$lib/shared/types/vault";
import type { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import type { NotesStore } from "$lib/features/note";
import type { EditorStore } from "$lib/features/editor";
import type { OpStore } from "$lib/app";
import type { SearchStore } from "$lib/features/search";
import type { NoteMeta } from "$lib/shared/types/note";
import type { FolderStats } from "$lib/shared/types/filetree";
import {
  DEFAULT_EDITOR_SETTINGS,
  SETTINGS_KEY,
  omit_global_only_keys,
  apply_global_only_overrides,
  type EditorSettings,
} from "$lib/shared/types/editor_settings";
import { migrate_ai_settings } from "$lib/features/ai";
import type {
  VaultChoosePathResult,
  VaultFolderCheckResult,
  VaultInitializeResult,
  VaultOpenResult,
} from "$lib/features/vault/types/vault_service_result";
import { parse_vault_link_question } from "$lib/features/vault/domain/vault_link_question";
import type { VaultLinkQuestion } from "$lib/features/vault/types/vault_link_question";
import { error_message } from "$lib/shared/utils/error_message";
import { create_logger } from "$lib/shared/utils/logger";
import { PAGE_SIZE } from "$lib/shared/constants/pagination";

const log = create_logger("vault_service");

export type AppMountConfig = {
  reset_app_state: boolean;
  bootstrap_default_vault_path: VaultPath | null;
  open_file_after_mount?: string | null;
  window_kind?: "main" | "viewer";
  bootstrap_as_folder?: boolean;
};

const RECENT_NOTES_KEY = "recent_notes";
const STARRED_PATHS_KEY = "starred_paths";
const PINNED_VAULT_IDS_KEY = "pinned_vault_ids";

type VaultOpenSnapshot = {
  root_contents: Awaited<ReturnType<NotesPort["list_folder_contents"]>>;
  folder_paths: string[];
  recent_vaults: Vault[];
  pinned_vault_ids: VaultId[];
  recent_notes: NoteMeta[];
  starred_paths: string[];
  editor_settings: EditorSettings;
};

class StaleVaultOpenError extends Error {
  constructor() {
    super("Stale vault-open request");
    this.name = "StaleVaultOpenError";
  }
}

class CancelledVaultOpenError extends Error {
  constructor() {
    super("The user cancelled the open of the vault");
    this.name = "CancelledVaultOpenError";
  }
}

export class VaultService {
  constructor(
    private readonly vault_port: VaultPort,
    private readonly notes_port: NotesPort,
    private readonly index_port: WorkspaceIndexPort,
    private readonly settings_port: SettingsPort,
    private readonly vault_settings_port: VaultSettingsPort,
    private readonly vault_store: VaultStore,
    private readonly notes_store: NotesStore,
    private readonly editor_store: EditorStore,
    private readonly op_store: OpStore,
    private readonly search_store: SearchStore,
    private readonly now_ms: () => number,
  ) {}

  private index_progress_unsubscribe: (() => void) | null = null;
  private embedding_progress_unsubscribe: (() => void) | null = null;
  private scan_stats_unsubscribe: (() => void) | null = null;
  private active_open_revision = 0;
  private resolve_link_question: ((approved: boolean) => void) | null = null;

  private get_active_vault_id(): VaultId | null {
    return this.vault_store.vault?.id ?? null;
  }

  private start_operation(operation_key: string): void {
    this.op_store.start(operation_key, this.now_ms());
  }

  private succeed_operation(operation_key: string): void {
    this.op_store.succeed(operation_key);
  }

  private fail_operation(
    operation_key: string,
    log_label: string,
    error: unknown,
  ): string {
    const message = error_message(error);
    log.error(log_label, { error: message });
    this.op_store.fail(operation_key, message);
    return message;
  }

  async initialize(config: AppMountConfig): Promise<VaultInitializeResult> {
    if (config.reset_app_state) {
      this.reset_app_state();
    }

    this.start_operation("app.startup");

    try {
      let editor_settings: EditorSettings | null = null;
      let root_total_count = 0;

      const opened = await this.open_bootstrap_vault(config);
      if (opened) {
        editor_settings = opened.editor_settings;
        root_total_count = opened.root_total_count;
      } else {
        const [recent_vaults, pinned_vault_ids] = await Promise.all([
          this.vault_port.list_vaults(),
          this.load_pinned_vault_ids(),
        ]);
        this.vault_store.set_recent_vaults(recent_vaults);
        this.vault_store.set_pinned_vault_ids(pinned_vault_ids);

        const current_vault_id = this.get_active_vault_id();
        if (current_vault_id) {
          editor_settings = this.vault_store.is_vault_mode
            ? await this.load_editor_settings(current_vault_id)
            : await this.load_browse_editor_settings();
        }
      }

      this.succeed_operation("app.startup");

      return {
        status: "ready",
        has_vault: this.vault_store.vault !== null,
        editor_settings,
        root_total_count,
      };
    } catch (error) {
      const message = this.fail_operation(
        "app.startup",
        "App startup failed",
        error,
      );
      return {
        status: "error",
        error: message,
      };
    }
  }

  private async open_bootstrap_vault(config: AppMountConfig): Promise<{
    editor_settings: EditorSettings;
    root_total_count: number;
  } | null> {
    const default_path = config.bootstrap_default_vault_path;
    if (this.vault_store.vault !== null || !default_path) return null;

    const open_revision = await this.begin_open_revision();
    try {
      return await this.open_vault(
        () =>
          config.bootstrap_as_folder
            ? this.vault_port.open_folder(default_path)
            : this.vault_port.open_vault(default_path),
        open_revision,
      );
    } catch (error) {
      if (error instanceof CancelledVaultOpenError) return null;
      throw error;
    }
  }

  async choose_vault_path(): Promise<VaultChoosePathResult> {
    try {
      const vault_path = await this.vault_port.choose_vault();
      if (!vault_path) {
        return { status: "cancelled" };
      }

      return {
        status: "selected",
        path: vault_path,
      };
    } catch (error) {
      return {
        status: "failed",
        error: error_message(error),
      };
    }
  }

  async is_vault_folder(
    vault_path: VaultPath,
  ): Promise<VaultFolderCheckResult> {
    try {
      const is_vault = await this.vault_port.is_vault_folder(vault_path);
      return { status: "checked", is_vault };
    } catch (error) {
      return { status: "failed", error: error_message(error) };
    }
  }

  async change_vault_by_path(vault_path: VaultPath): Promise<VaultOpenResult> {
    return this.change_vault(
      (revision) =>
        this.open_vault(() => this.vault_port.open_vault(vault_path), revision),
      "Choose vault failed",
    );
  }

  async change_vault_by_id(vault_id: VaultId): Promise<VaultOpenResult> {
    return this.change_vault(
      (revision) =>
        this.open_vault(
          () => this.vault_port.open_vault_by_id(vault_id),
          revision,
        ),
      "Select vault failed",
    );
  }

  async change_folder_by_path(vault_path: VaultPath): Promise<VaultOpenResult> {
    return this.change_vault(
      (revision) =>
        this.open_vault(
          () => this.vault_port.open_folder(vault_path),
          revision,
        ),
      "Open folder failed",
    );
  }

  async promote_current_to_vault(): Promise<VaultOpenResult> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id) {
      return { status: "failed", error: "No active vault to promote" };
    }

    return this.change_vault(
      (revision) =>
        this.open_vault(
          () => this.vault_port.promote_to_vault(vault_id),
          revision,
        ),
      "Promote to vault failed",
    );
  }

  async resolve_file_to_vault(file_path: string) {
    return this.vault_port.resolve_file_to_vault(file_path);
  }

  async toggle_vault_pin(
    vault_id: VaultId,
  ): Promise<{ status: "success" } | { status: "failed"; error: string }> {
    const exists = this.vault_store.recent_vaults.some(
      (vault) => vault.id === vault_id,
    );
    if (!exists) {
      return { status: "failed", error: "Vault not found in recent list" };
    }

    const previous_pinned_ids = [...this.vault_store.pinned_vault_ids];
    this.start_operation("vault.pin");
    this.vault_store.toggle_pinned_vault(vault_id);

    try {
      await this.save_pinned_vault_ids(this.vault_store.pinned_vault_ids);
      this.succeed_operation("vault.pin");
      return { status: "success" };
    } catch (error) {
      this.vault_store.set_pinned_vault_ids(previous_pinned_ids);
      const message = this.fail_operation(
        "vault.pin",
        "Toggle vault pin failed",
        error,
      );
      return { status: "failed", error: message };
    }
  }

  async select_pinned_vault_by_slot(
    slot: number,
  ): Promise<VaultOpenResult | { status: "skipped" }> {
    const vault_id = this.vault_store.get_pinned_vault_id_by_slot(slot);
    if (!vault_id) {
      return { status: "skipped" };
    }
    return this.change_vault_by_id(vault_id);
  }

  async remove_vault_from_registry(
    vault_id: VaultId,
  ): Promise<{ status: "success" } | { status: "failed"; error: string }> {
    if (this.vault_store.vault?.id === vault_id) {
      return { status: "failed", error: "Cannot remove active vault" };
    }

    const previous_recent_vaults = [...this.vault_store.recent_vaults];
    const previous_pinned_vault_ids = [...this.vault_store.pinned_vault_ids];
    this.start_operation("vault.remove");

    try {
      await this.vault_port.remove_vault(vault_id);
      const [recent_vaults, pinned_vault_ids] = await Promise.all([
        this.vault_port.list_vaults(),
        this.load_pinned_vault_ids(),
      ]);
      this.vault_store.set_recent_vaults(recent_vaults);
      this.vault_store.set_pinned_vault_ids(pinned_vault_ids);
      await this.save_pinned_vault_ids(this.vault_store.pinned_vault_ids);
      this.succeed_operation("vault.remove");
      return { status: "success" };
    } catch (error) {
      this.vault_store.set_recent_vaults(previous_recent_vaults);
      this.vault_store.set_pinned_vault_ids(previous_pinned_vault_ids);
      const message = this.fail_operation(
        "vault.remove",
        "Remove vault from registry failed",
        error,
      );
      return { status: "failed", error: message };
    }
  }

  async rebuild_index(): Promise<
    | { status: "success" }
    | { status: "skipped" }
    | { status: "failed"; error: string }
  > {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || !this.vault_store.is_vault_mode) {
      return { status: "skipped" };
    }
    if (
      this.op_store.is_pending("vault.reindex") ||
      this.search_store.index_progress.status === "indexing"
    ) {
      return { status: "skipped" };
    }

    this.start_operation("vault.reindex");

    try {
      await this.index_port.rebuild_index(vault_id);
      this.succeed_operation("vault.reindex");
      this.trigger_embed_sync(vault_id);
      return { status: "success" };
    } catch (error) {
      const message = this.fail_operation(
        "vault.reindex",
        "Reindex vault failed",
        error,
      );
      return {
        status: "failed",
        error: message,
      };
    }
  }

  async rebuild_embeddings(): Promise<
    | { status: "success" }
    | { status: "skipped" }
    | { status: "failed"; error: string }
  > {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || !this.vault_store.is_vault_mode) {
      return { status: "skipped" };
    }
    if (
      this.op_store.is_pending("vault.rebuild_embeddings") ||
      this.search_store.embedding_progress.status === "embedding"
    ) {
      return { status: "skipped" };
    }

    this.start_operation("vault.rebuild_embeddings");

    try {
      const run_result = this.wait_for_embedding_run(vault_id);
      await this.index_port.rebuild_embeddings(vault_id);
      const result = await run_result;
      if (result.status === "failed") {
        const message = this.fail_operation(
          "vault.rebuild_embeddings",
          "Rebuild embeddings failed",
          new Error(result.error),
        );
        return { status: "failed", error: message };
      }
      this.succeed_operation("vault.rebuild_embeddings");
      return { status: "success" };
    } catch (error) {
      const message = this.fail_operation(
        "vault.rebuild_embeddings",
        "Rebuild embeddings failed",
        error,
      );
      return { status: "failed", error: message };
    }
  }

  // Full-run rebuilds report only via "completed"/"failed" embedding events;
  // block_* events belong to incremental embed syncs and must not resolve this.
  // ponytail: never resolves if the backend dies mid-run — op stays pending
  // until vault reopen; add a timeout if that shows up in practice.
  private wait_for_embedding_run(
    vault_id: VaultId,
  ): Promise<{ status: "completed" } | { status: "failed"; error: string }> {
    return new Promise((resolve) => {
      const unsubscribe = this.index_port.subscribe_embedding_progress(
        (event) => {
          if (event.vault_id !== vault_id) return;
          if (event.status === "completed") {
            unsubscribe();
            resolve({ status: "completed" });
          } else if (event.status === "failed") {
            unsubscribe();
            resolve({ status: "failed", error: event.error });
          }
        },
      );
    });
  }

  async sync_index(): Promise<
    | { status: "success" }
    | { status: "skipped" }
    | { status: "failed"; error: string }
  > {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || !this.vault_store.is_vault_mode) {
      return { status: "skipped" };
    }
    if (this.search_store.index_progress.status === "indexing") {
      return { status: "skipped" };
    }

    this.start_operation("vault.sync_index");

    try {
      await this.index_port.sync_index(vault_id);
      this.succeed_operation("vault.sync_index");
      this.trigger_embed_sync(vault_id);
      return { status: "success" };
    } catch (error) {
      const message = this.fail_operation(
        "vault.sync_index",
        "Sync vault index failed",
        error,
      );
      return {
        status: "failed",
        error: message,
      };
    }
  }

  async sync_index_paths(
    changed_paths: string[],
    removed_paths: string[],
  ): Promise<void> {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || !this.vault_store.is_vault_mode) {
      return;
    }
    try {
      await this.index_port.sync_index_paths(
        vault_id,
        changed_paths,
        removed_paths,
      );
    } catch (error) {
      log.warn("Incremental index sync failed, will fall back to full sync", {
        error,
      });
      await this.index_port.sync_index(vault_id);
    }
    this.trigger_embed_sync(vault_id);
  }

  // Chase a completed index sync with an embedding pass so externally edited
  // notes re-embed promptly. Fire-and-forget is safe because the backend never
  // drops the request: it folds into a pass that is queued but not started, and
  // re-arms one that is already running (whose work snapshot predates this
  // call). Only changed content is re-embedded, so the enqueue can neither fail
  // nor delay the index sync itself.
  private trigger_embed_sync(vault_id: VaultId): void {
    void this.index_port.embed_sync(vault_id).catch((error: unknown) => {
      log.warn("Embedding sync after index update failed", { error });
    });
  }

  private async change_vault(
    open_fn: (
      revision: number,
    ) => Promise<{ editor_settings: EditorSettings; root_total_count: number }>,
    error_label: string,
  ): Promise<VaultOpenResult> {
    const open_revision = await this.begin_open_revision();
    this.start_operation("vault.change");

    try {
      const result = await open_fn(open_revision);
      if (!this.is_current_open_revision(open_revision)) {
        return { status: "stale" };
      }
      this.succeed_operation("vault.change");
      return {
        status: "opened",
        editor_settings: result.editor_settings,
        opened_from_vault_switch: true,
        root_total_count: result.root_total_count,
      };
    } catch (error) {
      if (error instanceof StaleVaultOpenError) {
        return { status: "stale" };
      }
      if (error instanceof CancelledVaultOpenError) {
        this.reset_change_operation();
        this.resume_present_vault(open_revision);
        return { status: "cancelled" };
      }
      const message = this.fail_operation("vault.change", error_label, error);
      return { status: "failed", error: message };
    }
  }

  private async open_vault(
    open_fn: () => Promise<Vault>,
    open_revision: number,
  ): Promise<{ editor_settings: EditorSettings; root_total_count: number }> {
    const vault = await this.open_with_approved_links(open_fn, open_revision);
    this.throw_if_stale(open_revision);
    return this.finish_open_vault(vault, open_revision);
  }

  // The backend refuses to open a vault whose .carbide folder leads out of it
  // until the user approves the targets.
  private async open_with_approved_links(
    open_fn: () => Promise<Vault>,
    open_revision: number,
  ): Promise<Vault> {
    for (;;) {
      try {
        return await open_fn();
      } catch (error) {
        const question = parse_vault_link_question(error_message(error));
        if (!question) throw error;
        this.throw_if_stale(open_revision);
        const is_approved = await this.ask_about_links(question);
        this.throw_if_stale(open_revision);
        if (!is_approved) throw new CancelledVaultOpenError();
        await this.vault_port.approve_vault_links(
          question.vault_id,
          question.links_hash,
        );
        this.throw_if_stale(open_revision);
      }
    }
  }

  private ask_about_links(question: VaultLinkQuestion): Promise<boolean> {
    return new Promise((resolve) => {
      this.resolve_link_question = resolve;
      this.vault_store.set_link_question(question);
    });
  }

  answer_link_question(is_approved: boolean): void {
    this.vault_store.set_link_question(null);
    this.resolve_link_question?.(is_approved);
    this.resolve_link_question = null;
  }

  private async finish_open_vault(
    vault: Vault,
    open_revision: number,
  ): Promise<{ editor_settings: EditorSettings; root_total_count: number }> {
    const snapshot = await this.load_open_vault_snapshot(vault, open_revision);
    this.throw_if_stale(open_revision);

    this.apply_open_vault_snapshot(vault, snapshot);

    this.follow_vault_index(vault, open_revision);

    return {
      editor_settings: snapshot.editor_settings,
      root_total_count: snapshot.root_contents.total_count,
    };
  }

  private follow_vault_index(vault: Vault, open_revision: number): void {
    if (vault.mode !== "vault") return;
    this.subscribe_vault_scan_stats_events(vault.id, open_revision);
    this.subscribe_open_vault_index_progress(vault.id, open_revision);
    this.subscribe_open_vault_embedding_progress(vault.id, open_revision);
    this.trigger_background_index_sync(vault.id, open_revision);
  }

  // The start of an open stops the index work of the vault that is open.
  private resume_present_vault(open_revision: number): void {
    const vault = this.vault_store.vault;
    if (vault) this.follow_vault_index(vault, open_revision);
  }

  private async load_open_vault_snapshot(
    vault: Vault,
    open_revision: number,
  ): Promise<VaultOpenSnapshot> {
    await this.vault_port.remember_last_vault(vault.id);
    this.throw_if_stale(open_revision);

    const [root_contents, folder_paths, recent_vaults, pinned_vault_ids] =
      await Promise.all([
        this.notes_port.list_folder_contents(vault.id, "", 0, PAGE_SIZE, false),
        this.notes_port.list_folders?.(vault.id) ?? Promise.resolve([]),
        this.vault_port.list_vaults(),
        this.load_pinned_vault_ids(),
      ]);
    this.throw_if_stale(open_revision);

    if (vault.mode !== "vault") {
      const editor_settings = await this.load_browse_editor_settings();
      return {
        root_contents,
        folder_paths,
        recent_vaults,
        pinned_vault_ids,
        recent_notes: [],
        starred_paths: [],
        editor_settings,
      };
    }

    const [recent_notes, starred_paths, editor_settings] = await Promise.all([
      this.load_recent_notes(vault.id),
      this.load_starred_paths(vault.id),
      this.load_editor_settings(vault.id),
    ]);

    return {
      root_contents,
      folder_paths,
      recent_vaults,
      pinned_vault_ids,
      recent_notes,
      starred_paths,
      editor_settings,
    };
  }

  private apply_open_vault_snapshot(vault: Vault, snapshot: VaultOpenSnapshot) {
    this.clear_open_runtime_subscriptions();
    this.notes_store.reset();
    this.editor_store.reset();
    this.search_store.reset();

    this.vault_store.set_vault(vault);
    this.notes_store.merge_folder_contents("", snapshot.root_contents);
    this.notes_store.set_folder_paths(snapshot.folder_paths);
    this.vault_store.set_recent_vaults(snapshot.recent_vaults);
    this.vault_store.set_pinned_vault_ids(snapshot.pinned_vault_ids);

    if (vault.mode === "vault") {
      this.notes_store.set_recent_notes(snapshot.recent_notes);
      this.notes_store.set_starred_paths(snapshot.starred_paths);
      this.notes_store.set_dashboard_stats_loading();
    }

    this.editor_store.clear_open_note();
  }

  async refresh_dashboard_stats(): Promise<
    | { status: "ready"; stats: FolderStats }
    | { status: "skipped" }
    | { status: "failed"; error: string }
  > {
    const vault_id = this.get_active_vault_id();
    if (!vault_id || !this.vault_store.is_vault_mode) {
      return { status: "skipped" };
    }

    this.notes_store.set_dashboard_stats_loading();
    const result = await this.fetch_dashboard_stats(vault_id);
    if (this.get_active_vault_id() !== vault_id) {
      return { status: "skipped" };
    }

    if (result.status === "ready") {
      this.notes_store.set_dashboard_stats(result.stats);
      return result;
    }

    this.notes_store.set_dashboard_stats_error(result.error);
    return result;
  }

  private trigger_dashboard_stats_refresh(
    vault_id: VaultId,
    open_revision: number,
  ) {
    void this.fetch_dashboard_stats(vault_id).then((result) => {
      if (!this.is_current_open_revision(open_revision)) {
        return;
      }
      if (this.get_active_vault_id() !== vault_id) {
        return;
      }
      if (result.status === "ready") {
        this.notes_store.set_dashboard_stats(result.stats);
        return;
      }
      this.notes_store.set_dashboard_stats_error(result.error);
    });
  }

  private async fetch_dashboard_stats(
    vault_id: VaultId,
  ): Promise<
    | { status: "ready"; stats: FolderStats }
    | { status: "failed"; error: string }
  > {
    try {
      const stats = await this.notes_port.get_folder_stats(vault_id, "");
      return {
        status: "ready",
        stats,
      };
    } catch (error) {
      const message = error_message(error);
      log.error("Load dashboard stats failed", { error: message, vault_id });
      return {
        status: "failed",
        error: message,
      };
    }
  }

  private subscribe_vault_scan_stats_events(
    vault_id: VaultId,
    open_revision: number,
  ) {
    this.scan_stats_unsubscribe = this.index_port.subscribe_vault_scan_stats(
      (event) => {
        if (!this.is_current_open_revision(open_revision)) return;
        if (event.vault_id !== vault_id) return;

        this.notes_store.set_dashboard_stats({
          note_count: event.note_count,
          folder_count: event.folder_count,
        });
        this.vault_store.update_note_count(event.note_count);
      },
    );
  }

  private subscribe_open_vault_index_progress(
    vault_id: VaultId,
    open_revision: number,
  ) {
    this.index_progress_unsubscribe = this.index_port.subscribe_index_progress(
      (event) => {
        if (!this.is_current_open_revision(open_revision)) {
          return;
        }
        if (event.vault_id === vault_id) {
          this.search_store.set_index_progress(event);
        }
      },
    );
  }

  private subscribe_open_vault_embedding_progress(
    vault_id: VaultId,
    open_revision: number,
  ) {
    this.embedding_progress_unsubscribe =
      this.index_port.subscribe_embedding_progress((event) => {
        if (!this.is_current_open_revision(open_revision)) {
          return;
        }
        if (event.vault_id === vault_id) {
          this.search_store.set_embedding_progress(event);
        }
      });
  }

  private trigger_background_index_sync(
    vault_id: VaultId,
    open_revision: number,
  ) {
    this.index_port
      .sync_index(vault_id)
      .then(() => {
        if (!this.is_current_open_revision(open_revision)) {
          return;
        }
        this.trigger_embed_sync(vault_id);
      })
      .catch((error: unknown) => {
        if (!this.is_current_open_revision(open_revision)) {
          return;
        }
        log.error("Background index sync failed", { error });
      });
  }

  private trigger_background_note_count_refresh(
    vault_id: VaultId,
    open_revision: number,
  ) {
    this.vault_port
      .refresh_note_count(vault_id)
      .then((count) => {
        if (!this.is_current_open_revision(open_revision)) return;
        if (count !== null && count !== undefined) {
          this.vault_store.update_note_count(count);
        }
      })
      .catch((error: unknown) => {
        if (!this.is_current_open_revision(open_revision)) return;
        log.error("Background note count refresh failed", { error });
      });
  }

  private async load_editor_settings(
    vault_id: VaultId,
  ): Promise<EditorSettings> {
    const get_global = (k: string) =>
      this.settings_port.get_setting<unknown>(k);

    const stored =
      await this.vault_settings_port.get_vault_setting<EditorSettings>(
        vault_id,
        SETTINGS_KEY,
      );
    if (stored) {
      const vault_only = omit_global_only_keys(
        stored as Record<string, unknown>,
      ) as Partial<EditorSettings>;
      const merged = { ...DEFAULT_EDITOR_SETTINGS, ...vault_only };
      const settings = await apply_global_only_overrides(merged, get_global);
      return this.apply_settings_migrations(settings);
    }

    const legacy =
      await this.settings_port.get_setting<EditorSettings>(SETTINGS_KEY);
    if (legacy) {
      const vault_only = omit_global_only_keys(
        legacy as Record<string, unknown>,
      ) as Partial<EditorSettings>;
      const migrated = { ...DEFAULT_EDITOR_SETTINGS, ...vault_only };
      await this.vault_settings_port.set_vault_setting(
        vault_id,
        SETTINGS_KEY,
        vault_only,
      );
      const settings = await apply_global_only_overrides(migrated, get_global);
      return this.apply_settings_migrations(settings);
    }

    return this.load_browse_editor_settings();
  }

  private async apply_settings_migrations(
    settings: EditorSettings,
  ): Promise<EditorSettings> {
    const raw = settings as unknown as Record<string, unknown>;

    delete raw["layout_preset"];
    delete raw["outline_mode"];

    const ai = migrate_ai_settings(raw);
    if (ai) {
      settings.ai_providers = ai.ai_providers;
      settings.ai_default_provider_id = ai.ai_default_provider_id;
      await this.settings_port.set_setting("ai_providers", ai.ai_providers);
      await this.settings_port.set_setting(
        "ai_default_provider_id",
        ai.ai_default_provider_id,
      );
    }

    if (
      "semantic_omnibar_fallback_enabled" in raw &&
      !("semantic_omnibar_enabled" in raw)
    ) {
      settings.semantic_omnibar_enabled = raw[
        "semantic_omnibar_fallback_enabled"
      ] as boolean;
    }

    return settings;
  }

  private async load_browse_editor_settings(): Promise<EditorSettings> {
    const get_global = (k: string) =>
      this.settings_port.get_setting<unknown>(k);
    const settings = await apply_global_only_overrides(
      { ...DEFAULT_EDITOR_SETTINGS },
      get_global,
    );
    return this.apply_settings_migrations(settings);
  }

  async save_recent_notes(
    vault_id: VaultId,
    recent_notes: NoteMeta[],
  ): Promise<void> {
    try {
      await this.vault_settings_port.set_vault_setting(
        vault_id,
        RECENT_NOTES_KEY,
        recent_notes,
      );
    } catch (error) {
      log.error("Save recent notes failed", { error });
    }
  }

  private async load_recent_notes(vault_id: VaultId): Promise<NoteMeta[]> {
    try {
      const stored = await this.vault_settings_port.get_vault_setting<unknown>(
        vault_id,
        RECENT_NOTES_KEY,
      );
      if (!stored || !Array.isArray(stored)) {
        return [];
      }
      const parsed = stored.filter((entry): entry is NoteMeta => {
        if (!entry || typeof entry !== "object") return false;
        const record = entry as Record<string, unknown>;
        return (
          typeof record.id === "string" &&
          typeof record.path === "string" &&
          typeof record.name === "string" &&
          typeof record.title === "string" &&
          typeof record.mtime_ms === "number" &&
          typeof record.size_bytes === "number"
        );
      });
      return parsed;
    } catch (error) {
      log.error("Load recent notes failed", { error });
      return [];
    }
  }

  async save_starred_paths(
    vault_id: VaultId,
    starred_paths: string[],
  ): Promise<void> {
    try {
      await this.vault_settings_port.set_vault_setting(
        vault_id,
        STARRED_PATHS_KEY,
        starred_paths,
      );
    } catch (error) {
      log.error("Save starred paths failed", { error });
    }
  }

  private async load_starred_paths(vault_id: VaultId): Promise<string[]> {
    try {
      const stored = await this.vault_settings_port.get_vault_setting<unknown>(
        vault_id,
        STARRED_PATHS_KEY,
      );
      if (!stored || !Array.isArray(stored)) {
        return [];
      }
      return stored.filter(
        (entry): entry is string => typeof entry === "string",
      );
    } catch (error) {
      log.error("Load starred paths failed", { error });
      return [];
    }
  }

  private async save_pinned_vault_ids(vault_ids: VaultId[]): Promise<void> {
    await this.settings_port.set_setting(PINNED_VAULT_IDS_KEY, vault_ids);
  }

  private async load_pinned_vault_ids(): Promise<VaultId[]> {
    try {
      const stored =
        await this.settings_port.get_setting<unknown>(PINNED_VAULT_IDS_KEY);
      if (!stored || !Array.isArray(stored)) {
        return [];
      }
      return stored
        .filter((entry): entry is string => typeof entry === "string")
        .map((vault_id) => as_vault_id(vault_id));
    } catch (error) {
      log.error("Load pinned vault IDs failed", { error });
      return [];
    }
  }

  private reset_app_state() {
    this.vault_store.reset();
    this.notes_store.reset();
    this.editor_store.reset();
    this.op_store.reset_all();
  }

  reset_change_operation() {
    this.op_store.reset("vault.change");
  }

  private async begin_open_revision(): Promise<number> {
    const current_vault_id = this.get_active_vault_id();
    this.active_open_revision += 1;
    const revision = this.active_open_revision;
    this.answer_link_question(false);
    this.clear_open_runtime_subscriptions();
    if (current_vault_id) {
      try {
        await this.index_port.cancel_index(current_vault_id);
      } catch (error) {
        log.error("Cancel index failed", { error });
      }
    }
    return revision;
  }

  private clear_open_runtime_subscriptions(): void {
    this.index_progress_unsubscribe?.();
    this.index_progress_unsubscribe = null;
    this.embedding_progress_unsubscribe?.();
    this.embedding_progress_unsubscribe = null;
    this.scan_stats_unsubscribe?.();
    this.scan_stats_unsubscribe = null;
  }

  private is_current_open_revision(revision: number): boolean {
    return revision === this.active_open_revision;
  }

  private throw_if_stale(revision: number): void {
    if (!this.is_current_open_revision(revision)) {
      throw new StaleVaultOpenError();
    }
  }
}
