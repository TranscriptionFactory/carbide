import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { VaultStore } from "$lib/features/vault";
import type { EditorStore } from "$lib/features/editor";
import type { TabStore } from "$lib/features/tab";
import type { TabService } from "$lib/features/tab";
import type { NoteService } from "$lib/features/note";
import type { FolderService } from "$lib/features/folder";
import type { WatcherService } from "$lib/features/watcher";
import type { GraphService } from "$lib/features/graph";
import type { CanvasService } from "$lib/features/canvas";
import type { DocumentService } from "$lib/features/document";
import type { ActionRegistry } from "$lib/app/action_registry/action_registry";
import type { VaultFsEvent } from "$lib/features/watcher";
import type { WorkspaceReconcile } from "$lib/app/orchestration/workspace_reconcile";
import { reconcile_workspace } from "$lib/app/orchestration/workspace_reconcile";
import { create_debounced_task_controller } from "$lib/reactors/debounced_task";
import { create_logger } from "$lib/shared/utils/logger";
import { paths_equal_ignore_case } from "$lib/shared/utils/path";
import { as_note_path, type NotePath } from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import type { Pane } from "$lib/features/tab";

const log = create_logger("watcher_reactor");
const TREE_REFRESH_DEBOUNCE_MS = 300;

function is_ignore_config_path(path: string): boolean {
  return path === ".gitignore" || path === ".vaultignore";
}

type AgentMoveEvent = Extract<
  VaultFsEvent,
  { type: "move_started" | "move_ended" }
>;

export type BackgroundTabInfo = { is_dirty: boolean } | null;

export type OpenDocumentInfo = { tab_id: string } | null;

export type WatcherIndexHint = { changed?: string; removed?: string };

type WatcherEventAction =
  | { action: "reload"; note_path: NotePath }
  | { action: "mark_conflict"; note_path: NotePath }
  | { action: "invalidate_tab_cache"; note_path: NotePath }
  | { action: "reload_document"; tab_id: string }
  | { action: "refresh_tree" }
  | { action: "clear_and_refresh"; note_path: NotePath }
  | { action: "remove_background_tab_and_refresh"; note_path: NotePath }
  | { action: "log_only"; path: string }
  | { action: "ignore" };

// Two orthogonal axes. The action says what the editor and the tree do; the
// index fields say what the search index is told. An external write reaches
// the index whether its note is open, dirty, in a background tab, or untouched.
export type WatcherEventDecision = WatcherEventAction & {
  affects_index?: boolean;
  index_hint?: WatcherIndexHint;
};

function refreshes_tree(action: WatcherEventDecision["action"]): boolean {
  return (
    action === "refresh_tree" ||
    action === "clear_and_refresh" ||
    action === "remove_background_tab_and_refresh"
  );
}

function resolve_asset_decision(
  asset_path: string,
  find_open_document: (path: string) => OpenDocumentInfo,
): WatcherEventDecision {
  const doc = find_open_document(asset_path);
  if (!doc) return { action: "log_only", path: asset_path };
  return { action: "reload_document", tab_id: doc.tab_id };
}

// A change to the note shown only in the secondary pane is decided against
// that pane's buffer, exactly as the primary editor's note is.
export function resolve_shown_note(
  event: VaultFsEvent,
  primary: OpenNoteState | null,
  secondary: OpenNoteState | null,
): { pane: Pane; note: OpenNoteState | null } {
  const shows = (note: OpenNoteState | null) =>
    event.type === "note_changed_externally" &&
    note !== null &&
    paths_equal_ignore_case(note.meta.path, event.note_path);
  if (!shows(primary) && shows(secondary)) {
    return { pane: "secondary", note: secondary };
  }
  return { pane: "primary", note: primary };
}

export function resolve_watcher_event_decision(
  event: VaultFsEvent,
  current_vault_id: string | null,
  open_note_path: string | null,
  is_dirty: boolean,
  find_background_tab: (path: string) => BackgroundTabInfo,
  find_open_document: (path: string) => OpenDocumentInfo,
): WatcherEventDecision {
  if (event.vault_id !== current_vault_id) {
    return { action: "ignore" };
  }

  switch (event.type) {
    case "note_changed_externally": {
      const np = as_note_path(event.note_path);
      const index = {
        affects_index: true,
        index_hint: { changed: event.note_path },
      } as const;

      if (
        open_note_path &&
        paths_equal_ignore_case(event.note_path, open_note_path)
      ) {
        return is_dirty
          ? { action: "mark_conflict", note_path: np, ...index }
          : { action: "reload", note_path: np, ...index };
      }

      const bg = find_background_tab(event.note_path);
      if (bg) {
        return bg.is_dirty
          ? { action: "mark_conflict", note_path: np, ...index }
          : { action: "invalidate_tab_cache", note_path: np, ...index };
      }

      return { action: "ignore", ...index };
    }
    case "note_added":
      return {
        action: "refresh_tree",
        affects_index: true,
        index_hint: { changed: event.note_path },
      };
    case "note_removed": {
      const rp = as_note_path(event.note_path);
      if (
        open_note_path &&
        paths_equal_ignore_case(event.note_path, open_note_path)
      ) {
        return is_dirty
          ? { action: "mark_conflict", note_path: rp }
          : { action: "clear_and_refresh", note_path: rp, affects_index: true };
      }
      const removed_bg = find_background_tab(event.note_path);
      if (removed_bg) {
        return removed_bg.is_dirty
          ? { action: "mark_conflict", note_path: rp }
          : {
              action: "remove_background_tab_and_refresh",
              note_path: rp,
              affects_index: true,
            };
      }
      return {
        action: "refresh_tree",
        affects_index: true,
        index_hint: { removed: event.note_path },
      };
    }
    case "asset_changed":
      if (is_ignore_config_path(event.asset_path)) {
        return { action: "refresh_tree", affects_index: true };
      }
      return resolve_asset_decision(event.asset_path, find_open_document);
    case "folder_created":
      return { action: "refresh_tree", affects_index: false };
    case "folder_removed":
      return { action: "refresh_tree", affects_index: false };
    case "move_started":
    case "move_ended":
      return { action: "ignore" };
  }
}

export type GraphInvalidation =
  | { kind: "note"; note_path: string }
  | { kind: "all" };

export function resolve_graph_invalidation(
  event: VaultFsEvent,
  current_vault_id: string | null,
): GraphInvalidation | null {
  if (event.vault_id !== current_vault_id) return null;

  switch (event.type) {
    case "note_changed_externally":
      return { kind: "note", note_path: event.note_path };
    case "note_added":
    case "note_removed":
      return { kind: "all" };
    default:
      return null;
  }
}

export function create_watcher_reactor(
  vault_store: VaultStore,
  editor_store: EditorStore,
  tab_store: TabStore,
  tab_service: TabService,
  note_service: NoteService,
  watcher_service: WatcherService,
  action_registry: ActionRegistry,
  graph_service: GraphService,
  workspace_reconcile: WorkspaceReconcile | undefined,
  document_service: Pick<
    DocumentService,
    "find_open_document" | "reload_document"
  >,
  folder_service: Pick<FolderService, "follow_move">,
  canvas_service?: Pick<CanvasService, "reload_board">,
): () => void {
  return $effect.root(() => {
    let pending_tree_refresh = false;
    let pending_full_sync = false;
    let pending_changed_paths: string[] = [];
    let pending_removed_paths: string[] = [];
    const reconcile_task = create_debounced_task_controller<void>({
      run: () => {
        const is_vault = vault_store.is_vault_mode;
        const refresh_tree = pending_tree_refresh;
        const full_sync = pending_full_sync && is_vault;
        const changed = [...new Set(pending_changed_paths)];
        const removed = [...new Set(pending_removed_paths)];
        pending_tree_refresh = false;
        pending_full_sync = false;
        pending_changed_paths = [];
        pending_removed_paths = [];

        const has_incremental = changed.length > 0 || removed.length > 0;
        void reconcile_workspace(
          action_registry,
          {
            refresh_tree,
            sync_index: full_sync,
            sync_index_paths:
              !full_sync && has_incremental && is_vault
                ? { changed, removed }
                : undefined,
          },
          {
            workspace_reconcile,
            is_vault_mode: is_vault,
          },
        );
      },
    });

    function schedule_reconcile(
      refresh_tree: boolean,
      index_hint: WatcherIndexHint | null,
    ) {
      if (refresh_tree) {
        pending_tree_refresh = true;
      }
      if (index_hint) {
        if (index_hint.changed) {
          pending_changed_paths.push(index_hint.changed);
        } else if (index_hint.removed) {
          pending_removed_paths.push(index_hint.removed);
        } else {
          pending_full_sync = true;
        }
      }
      reconcile_task.schedule(undefined, TREE_REFRESH_DEBOUNCE_MS);
    }

    function find_background_tab(path: string): BackgroundTabInfo {
      const tab = tab_store.find_tab_by_path(as_note_path(path));
      if (!tab || tab.id === tab_store.active_tab_id) return null;
      return { is_dirty: tab.is_dirty };
    }

    function self_write_path(event: VaultFsEvent): string | null {
      if (event.type === "note_changed_externally") return event.note_path;
      if (event.type === "note_added") return event.note_path;
      if (event.type === "note_removed") return event.note_path;
      if (event.type === "asset_changed") return event.asset_path;
      return null;
    }

    // note_added peeks instead of consuming: the rename finishing an atomic
    // self-write can surface as a Create, and the arming must survive it to
    // also swallow the Modify that follows for the same path.
    function is_self_write(event: VaultFsEvent, path: string): boolean {
      if (event.type === "note_added") {
        return watcher_service.peek_suppressed(path, {
          kind: "change",
          mtime_ms: event.mtime_ms,
        });
      }
      if (event.type === "note_removed") {
        return watcher_service.is_suppressed(path, { kind: "removal" });
      }
      if (event.type === "note_changed_externally") {
        return watcher_service.is_suppressed(path, {
          kind: "change",
          mtime_ms: event.mtime_ms,
        });
      }
      return watcher_service.is_suppressed(path);
    }

    function handle_move(event: AgentMoveEvent) {
      if (event.vault_id !== vault_store.vault?.id) return;
      if (event.type === "move_started") {
        watcher_service.begin_move(event.path);
        return;
      }
      const { path, new_path, is_folder } = event;
      if (new_path !== null) {
        folder_service.follow_move({ path, is_folder }, new_path);
      }
      watcher_service.end_move(path);
    }

    function handle_event(event: VaultFsEvent) {
      if (event.type === "move_started" || event.type === "move_ended") {
        handle_move(event);
        return;
      }
      if (
        event.type === "asset_changed" &&
        event.asset_path.endsWith(".canvas")
      ) {
        void canvas_service
          ?.reload_board(event.vault_id, event.asset_path)
          .catch((error: unknown) => {
            log.from_error("Board reload failed", error);
          });
      }
      const written_path = self_write_path(event);
      if (written_path !== null && is_self_write(event, written_path)) {
        log.info("Suppressed self-triggered event", {
          event: event.type,
          path: written_path,
          mtime_ms: "mtime_ms" in event ? event.mtime_ms : null,
        });
        return;
      }

      const current_vault_id = vault_store.vault?.id ?? null;

      const graph_invalidation = resolve_graph_invalidation(
        event,
        current_vault_id,
      );
      if (graph_invalidation) {
        void graph_service.invalidate_cache(
          graph_invalidation.kind === "note"
            ? graph_invalidation.note_path
            : undefined,
        );
      }

      const shown = resolve_shown_note(
        event,
        editor_store.open_note,
        note_service.secondary_open_note(),
      );
      // The tabs of a note that Carbide or an agent tool moves get its new path when the move
      // ends. Until then no open note counts as removed.
      const is_own_move =
        event.type === "note_removed" &&
        watcher_service.is_moved_away(event.note_path);
      const decision = resolve_watcher_event_decision(
        event,
        current_vault_id,
        is_own_move ? null : (shown.note?.meta.path ?? null),
        shown.note?.is_dirty ?? false,
        is_own_move ? () => null : find_background_tab,
        (path) => document_service.find_open_document(path),
      );

      switch (decision.action) {
        case "reload":
          if (shown.pane === "secondary") {
            void tab_service.reload_secondary_note(decision.note_path);
            break;
          }
          void note_service.open_note(decision.note_path, false, {
            force_reload: true,
          });
          break;
        case "mark_conflict":
          log.info("Watcher raised the external-modification card", {
            event: event.type,
            path: decision.note_path,
            arming_age_ms: watcher_service.arming_age_ms(decision.note_path),
          });
          tab_service.mark_conflict(decision.note_path);
          break;
        case "invalidate_tab_cache":
          tab_service.invalidate_cache(decision.note_path);
          break;
        case "clear_and_refresh":
          note_service.clear_open_note();
          tab_service.remove_tab(decision.note_path);
          void action_registry.execute(ACTION_IDS.tab_show_active);
          break;
        case "remove_background_tab_and_refresh":
          tab_service.remove_tab(decision.note_path);
          break;
        case "reload_document":
          log.info("Reloading document changed on disk", {
            tab_id: decision.tab_id,
          });
          void document_service
            .reload_document(decision.tab_id)
            .catch((error: unknown) => {
              log.error("Document reload failed", {
                tab_id: decision.tab_id,
                error,
              });
            });
          break;
        case "log_only": {
          log.info("Asset changed externally", { path: decision.path });
          const vid = vault_store.vault?.id;
          if (vid) {
            void note_service.invalidate_asset_cache(vid, decision.path);
          }
          break;
        }
        case "refresh_tree":
        case "ignore":
          break;
      }

      const wants_tree = refreshes_tree(decision.action);
      const wants_index = decision.affects_index === true;
      if (!wants_tree && !wants_index) return;

      if (watcher_service.is_tree_refresh_suppressed) {
        log.info("Workspace reconcile suppressed during move operation");
        return;
      }
      schedule_reconcile(
        wants_tree,
        wants_index ? (decision.index_hint ?? {}) : null,
      );
    }

    $effect(() => {
      const vault = vault_store.vault;
      if (!vault) {
        void watcher_service.stop();
        return;
      }

      const unsub = watcher_service.subscribe(handle_event);
      void watcher_service.start(vault.id);

      return () => {
        unsub();
        reconcile_task.cancel();
        void watcher_service.stop();
      };
    });
  });
}
