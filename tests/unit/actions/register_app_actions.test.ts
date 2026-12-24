import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_app_actions } from "$lib/app/orchestration/app_actions";
import type { WorkspaceReconcile } from "$lib/app/orchestration/workspace_reconcile";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { GraphStore } from "$lib/features/graph";
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { TaskStore } from "$lib/features/task/state/task_store.svelte";
import { OutlineStore } from "$lib/features/outline";
import { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import { DEFAULT_HOTKEYS } from "$lib/features/hotkey";
import {
  as_markdown_text,
  as_note_path,
  as_vault_id,
  as_vault_path,
} from "$lib/shared/types/ids";
import type { OpenNoteState } from "$lib/shared/types/editor";
import type { Vault } from "$lib/shared/types/vault";
import { toast } from "svelte-sonner";

vi.mock("svelte-sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn().mockReturnValue("toast-id"),
    dismiss: vi.fn(),
  },
}));

type HarnessOptions = {
  reset_app_state?: boolean;
  workspace_reconcile?: WorkspaceReconcile;
};

function create_app_note(path = "notes/a.md"): OpenNoteState {
  return {
    meta: {
      id: as_note_path(path),
      path: as_note_path(path),
      name: "a.md",
      title: "a",
      blurb: "",
      mtime_ms: 0,
      ctime_ms: 0,
      size_bytes: 0,
      file_type: null,
    },
    markdown: as_markdown_text("# A"),
    buffer_id: path,
    is_dirty: false,
  };
}

function create_harness(options: HarnessOptions = {}) {
  const registry = new ActionRegistry();
  const stores = {
    ui: new UIStore(),
    vault: new VaultStore(),
    notes: new NotesStore(),
    editor: new EditorStore(),
    op: new OpStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    git: new GitStore(),
    graph: new GraphStore(),
    bases: new BasesStore(),
    task: new TaskStore(),
    outline: new OutlineStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    assistant_proposals: new AssistantProposalStore(),
  };

  const services = {
    vault: {
      initialize: vi.fn().mockResolvedValue({
        status: "ready",
        has_vault: false,
        editor_settings: null,
        root_total_count: 0,
      }),
      resolve_file_to_vault: vi.fn().mockResolvedValue(null),
      change_vault_by_path: vi.fn().mockResolvedValue({ status: "ok" }),
      change_folder_by_path: vi.fn().mockResolvedValue({ status: "ok" }),
      promote_current_to_vault: vi.fn().mockResolvedValue({ status: "ok" }),
    },
    settings: {
      load_recent_command_ids: vi.fn().mockResolvedValue(["settings.open"]),
      load_pane_size: vi.fn().mockResolvedValue(null),
      load_welcome_state: vi.fn().mockResolvedValue({ seen_version: 999 }),
    },
    hotkey: {
      load_hotkey_overrides: vi.fn().mockResolvedValue([]),
      merge_config: vi.fn().mockReturnValue({ bindings: DEFAULT_HOTKEYS }),
    },
    theme: {
      load_themes: vi.fn().mockResolvedValue({
        user_themes: [],
        active_theme_id: "theme-light",
        color_scheme_preference: "light",
        system_light_theme_id: "theme-light",
        system_dark_theme_id: "theme-dark",
      }),
    },
    editor: {
      mount: vi.fn().mockResolvedValue(undefined),
      unmount: vi.fn(),
      is_document_shared: vi.fn(() => false),
      sync_visual_from_markdown_diff: vi.fn(),
      flush_shared_document: vi.fn(),
    },
    reference: {} as any,
  };

  const execute_folder_refresh_tree = vi.fn().mockResolvedValue(undefined);
  const execute_git_check_repo = vi.fn().mockResolvedValue(undefined);
  const execute_open_vault_dashboard = vi.fn().mockResolvedValue(undefined);
  const execute_note_open = vi.fn().mockResolvedValue(undefined);
  const execute_vault_select = vi.fn().mockResolvedValue(undefined);

  register_app_actions({
    registry,
    workspace_reconcile: options.workspace_reconcile,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: options.reset_app_state ?? false,
      bootstrap_default_vault_path: null,
    },
  });

  registry.register({
    id: ACTION_IDS.folder_refresh_tree,
    label: "Refresh Folder Tree",
    execute: execute_folder_refresh_tree,
  });

  registry.register({
    id: ACTION_IDS.git_check_repo,
    label: "Check Git Repo",
    execute: execute_git_check_repo,
  });

  registry.register({
    id: ACTION_IDS.ui_open_vault_dashboard,
    label: "Open Vault Dashboard",
    execute: execute_open_vault_dashboard,
  });

  registry.register({
    id: ACTION_IDS.note_open,
    label: "Open Note",
    execute: execute_note_open,
  });

  registry.register({
    id: ACTION_IDS.vault_select,
    label: "Select Vault",
    execute: execute_vault_select,
  });

  return {
    registry,
    stores,
    services,
    execute_folder_refresh_tree,
    execute_git_check_repo,
    execute_open_vault_dashboard,
    execute_note_open,
    execute_vault_select,
  };
}

describe("register_app_actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("initializes app state and loads vault UI when vault exists", async () => {
    const {
      registry,
      stores,
      services,
      execute_folder_refresh_tree,
      execute_git_check_repo,
      execute_open_vault_dashboard,
    } = create_harness();

    services.vault.initialize.mockImplementation(() => {
      stores.vault.set_vault({
        id: as_vault_id("active"),
        name: "Active",
        path: as_vault_path("/vault/active"),
        created_at: 0,
        mode: "vault",
      });
      return {
        status: "ready" as const,
        has_vault: true,
        editor_settings: {
          ...stores.ui.editor_settings,
          show_vault_dashboard_on_open: true,
        },
        root_total_count: 0,
      };
    });

    await registry.execute(ACTION_IDS.app_mounted);

    expect(stores.ui.startup).toEqual({ status: "idle", error: null });
    expect(execute_folder_refresh_tree).not.toHaveBeenCalled();
    expect(execute_git_check_repo).toHaveBeenCalledTimes(1);
    expect(execute_open_vault_dashboard).toHaveBeenCalledTimes(1);
    expect(services.hotkey.merge_config).toHaveBeenCalledWith(
      DEFAULT_HOTKEYS,
      [],
    );
  });

  it("uses workspace_reconcile when mounting a ready vault", async () => {
    const workspace_reconcile = vi.fn().mockResolvedValue(undefined);
    const { registry, stores, services, execute_folder_refresh_tree } =
      create_harness({ workspace_reconcile });

    services.vault.initialize.mockImplementation(() => {
      stores.vault.set_vault({
        id: as_vault_id("active"),
        name: "Active",
        path: as_vault_path("/vault/active"),
        created_at: 0,
        mode: "vault",
      });
      return {
        status: "ready" as const,
        has_vault: true,
        editor_settings: { ...stores.ui.editor_settings },
        root_total_count: 0,
      };
    });

    await registry.execute(ACTION_IDS.app_mounted);

    expect(workspace_reconcile).not.toHaveBeenCalled();
    expect(execute_folder_refresh_tree).not.toHaveBeenCalled();
  });

  it("sets startup error state when vault initialization fails", async () => {
    const {
      registry,
      stores,
      services,
      execute_folder_refresh_tree,
      execute_git_check_repo,
      execute_open_vault_dashboard,
    } = create_harness();

    services.vault.initialize.mockResolvedValue({
      status: "error",
      error: "startup failed",
    });

    await registry.execute(ACTION_IDS.app_mounted);

    expect(stores.ui.startup).toEqual({
      status: "error",
      error: "startup failed",
    });
    expect(execute_folder_refresh_tree).not.toHaveBeenCalled();
    expect(execute_git_check_repo).not.toHaveBeenCalled();
    expect(execute_open_vault_dashboard).not.toHaveBeenCalled();
  });

  it("resets UI state on mount when reset_app_state is true", async () => {
    const { registry, stores } = create_harness({ reset_app_state: true });
    const reset_for_new_vault_spy = vi.spyOn(stores.ui, "reset_for_new_vault");

    await registry.execute(ACTION_IDS.app_mounted);

    expect(reset_for_new_vault_spy).toHaveBeenCalledTimes(1);
    expect(stores.ui.editor_settings).toEqual({ ...DEFAULT_EDITOR_SETTINGS });
    expect(stores.ui.startup).toEqual({ status: "idle", error: null });
  });

  it("mounts and unmounts editor via editor service", async () => {
    const { registry, services } = create_harness();
    const note = create_app_note();
    const root = {} as HTMLDivElement;

    await registry.execute(ACTION_IDS.app_editor_mount, root, note);

    expect(services.editor.mount).toHaveBeenCalledWith({ root, note });

    await registry.execute(ACTION_IDS.app_editor_unmount);

    expect(services.editor.unmount).toHaveBeenCalledTimes(1);
  });

  describe("sync visual from store", () => {
    function open_in_source_mode(
      stores: ReturnType<typeof create_harness>["stores"],
    ) {
      const note = create_app_note();
      stores.editor.set_open_note(note);
      stores.editor.set_editor_mode("source");
      return note;
    }

    it("syncs the visual doc in source mode when the note is open in another pane", async () => {
      const { registry, stores, services } = create_harness();
      const note = open_in_source_mode(stores);
      services.editor.is_document_shared.mockReturnValue(true);

      await registry.execute(ACTION_IDS.editor_sync_visual_from_store);

      expect(
        services.editor.sync_visual_from_markdown_diff,
      ).toHaveBeenCalledWith(note.markdown);
    });

    it("does no sync work in source mode when the note is open in one pane only", async () => {
      const { registry, stores, services } = create_harness();
      open_in_source_mode(stores);

      await registry.execute(ACTION_IDS.editor_sync_visual_from_store);

      expect(
        services.editor.sync_visual_from_markdown_diff,
      ).not.toHaveBeenCalled();
    });

    it("keeps syncing in the in-pane split whether or not the note is shared", async () => {
      const { registry, stores, services } = create_harness();
      const note = open_in_source_mode(stores);
      stores.editor.set_split_view(true);

      await registry.execute(ACTION_IDS.editor_sync_visual_from_store);

      expect(
        services.editor.sync_visual_from_markdown_diff,
      ).toHaveBeenCalledWith(note.markdown);
    });
  });

  it("flushes the shared note document through the editor service", async () => {
    const { registry, services } = create_harness();

    await registry.execute(ACTION_IDS.editor_flush_shared_document);

    expect(services.editor.flush_shared_document).toHaveBeenCalledTimes(1);
  });

  it("shows desktop-only info toast when checking updates outside tauri", async () => {
    const { registry } = create_harness();

    await registry.execute(ACTION_IDS.app_check_for_updates);

    expect(toast.info).toHaveBeenCalledWith(
      "Updates are only available in the desktop app",
    );
  });

  describe("app_handle_file_open", () => {
    function create_vault(id: string, path: string): Vault {
      return {
        id: as_vault_id(id),
        name: id,
        path: path,
        note_count: 0,
        created_at: 0,
        mode: "vault",
      } as Vault;
    }

    it("opens note in current vault when file resolves to active vault", async () => {
      const { registry, stores, services, execute_note_open } =
        create_harness();
      stores.vault.set_vault(create_vault("v1", "/vaults/v1"));

      services.vault.resolve_file_to_vault = vi.fn().mockResolvedValue({
        vault_id: "v1",
        vault_path: "/vaults/v1",
        relative_path: "notes/hello.md",
      });

      await registry.execute(
        ACTION_IDS.app_handle_file_open,
        "/vaults/v1/notes/hello.md",
      );

      expect(execute_note_open).toHaveBeenCalledWith({
        note_path: as_note_path("notes/hello.md"),
        cleanup_if_missing: false,
      });
    });

    it("opens parent dir as folder when no vault is active and file not in known vault", async () => {
      const { registry, services, execute_note_open } = create_harness();

      services.vault.resolve_file_to_vault = vi.fn().mockResolvedValue(null);
      services.vault.change_folder_by_path = vi.fn().mockResolvedValue({
        status: "ok",
      });

      await registry.execute(
        ACTION_IDS.app_handle_file_open,
        "/Users/foo/docs/readme.md",
      );

      expect(services.vault.change_folder_by_path).toHaveBeenCalledWith(
        "/Users/foo/docs",
      );
      expect(execute_note_open).toHaveBeenCalledWith({
        note_path: as_note_path("readme.md"),
        cleanup_if_missing: false,
      });
    });

    it("opens no note when the user cancels the open of its vault", async () => {
      const { registry, services, execute_note_open } = create_harness();
      services.vault.change_folder_by_path = vi
        .fn()
        .mockResolvedValue({ status: "cancelled" });

      await registry.execute(ACTION_IDS.app_handle_file_open, "/some/file.md");

      expect(execute_note_open).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    });

    it("toasts error when file open fails", async () => {
      const { registry, services } = create_harness();

      services.vault.resolve_file_to_vault = vi
        .fn()
        .mockRejectedValue(new Error("boom"));

      await registry.execute(ACTION_IDS.app_handle_file_open, "/some/file.md");

      expect(toast.error).toHaveBeenCalledWith("Failed to open file");
    });
  });

  describe("set_note_width", () => {
    function open_note_with_markdown(
      stores: ReturnType<typeof create_harness>["stores"],
      markdown: string,
    ) {
      stores.editor.set_open_note({
        ...create_app_note(),
        markdown: as_markdown_text(markdown),
      });
    }

    it("writes frontmatter and clears the transient override when frontmatter is writable", async () => {
      const { registry, stores } = create_harness();
      const execute_metadata_update = vi.fn().mockResolvedValue(undefined);
      registry.register({
        id: ACTION_IDS.metadata_update_property,
        label: "Update Property",
        execute: execute_metadata_update,
      });

      open_note_with_markdown(stores, "# A");
      stores.editor.set_width_mode_override(as_note_path("notes/a.md"), "wide");

      await registry.execute(ACTION_IDS.editor_set_width_wide);

      expect(execute_metadata_update).toHaveBeenCalledWith("_width", "wide");
      expect(stores.editor.width_mode_overrides).toEqual({});
    });

    it("sets a transient override without writing frontmatter when frontmatter is not writable", async () => {
      const { registry, stores } = create_harness();
      const execute_metadata_update = vi.fn().mockResolvedValue(undefined);
      registry.register({
        id: ACTION_IDS.metadata_update_property,
        label: "Update Property",
        execute: execute_metadata_update,
      });

      open_note_with_markdown(stores, "---\n_width: wide\nBody");

      await registry.execute(ACTION_IDS.editor_set_width_wide);

      expect(execute_metadata_update).not.toHaveBeenCalled();
      expect(stores.editor.width_mode_overrides).toEqual({
        "notes/a.md": "wide",
      });
    });
  });
});
