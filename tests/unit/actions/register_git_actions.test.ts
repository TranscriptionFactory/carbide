import { beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_git_actions } from "$lib/features/git/application/git_actions";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import {
  CanvasStore,
  CanvasService,
  create_canvas_tauri_adapter,
} from "$lib/features/canvas";
import { DocumentStore } from "$lib/features/document";
import { GraphStore } from "$lib/features/graph";
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { TaskStore } from "$lib/features/task/state/task_store.svelte";
import { OutlineStore } from "$lib/features/outline";
import { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import {
  as_markdown_text,
  as_note_path,
  as_vault_id,
  as_vault_path,
} from "$lib/shared/types/ids";
import { toast } from "svelte-sonner";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";

vi.mock("svelte-sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn().mockReturnValue("toast-id"),
  },
}));

function create_harness() {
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
    canvas: new CanvasStore(),
    document: new DocumentStore(),
    graph: new GraphStore(),
    bases: new BasesStore(),
    task: new TaskStore(),
    outline: new OutlineStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    assistant_proposals: new AssistantProposalStore(),
  };

  const services = {
    note: {
      open_note: vi.fn().mockResolvedValue({
        status: "opened",
        selected_folder_path: "notes",
      }),
      clear_open_note: vi.fn(),
    },
    editor: {
      close_buffer: vi.fn(),
      set_editable: vi.fn(),
    },
    tab: {
      remove_tab: vi.fn(),
    },
    git: {
      check_repo: vi.fn().mockResolvedValue(undefined),
      init_repo: vi.fn().mockResolvedValue({ status: "initialized" }),
      refresh_status: vi.fn().mockResolvedValue(undefined),
      commit_all: vi.fn().mockResolvedValue(undefined),
      load_history: vi.fn().mockResolvedValue(undefined),
      load_more_history: vi.fn().mockResolvedValue(undefined),
      get_diff: vi
        .fn()
        .mockResolvedValue({ additions: 1, deletions: 0, hunks: [] }),
      get_file_at_commit: vi.fn().mockResolvedValue("# at commit"),
      restore_version: vi.fn().mockResolvedValue(undefined),
      discard_file: vi
        .fn()
        .mockImplementation((path: string) =>
          Promise.resolve({ status: "discarded", paths: [path] }),
        ),
      discard_all: vi
        .fn()
        .mockImplementation((paths: string[]) =>
          Promise.resolve({ status: "discarded", paths }),
        ),
      create_checkpoint: vi.fn().mockResolvedValue({ status: "created" }),
      push: vi
        .fn()
        .mockResolvedValue({ success: true, message: null, error: null }),
      fetch_remote: vi
        .fn()
        .mockResolvedValue({ success: true, message: null, error: null }),
      pull: vi
        .fn()
        .mockResolvedValue({ success: true, message: null, error: null }),
      sync: vi
        .fn()
        .mockResolvedValue({ success: true, message: null, error: null }),
      resolve_conflict: vi.fn().mockResolvedValue({ status: "done" }),
      mark_resolved: vi.fn().mockResolvedValue({ status: "done" }),
      finish_pull: vi.fn().mockResolvedValue({ status: "done" }),
      cancel_pull: vi.fn().mockResolvedValue({ status: "done" }),
      add_remote: vi
        .fn()
        .mockResolvedValue({ success: true, message: null, error: null }),
    },
    reference: {} as any,
  };

  const read_board = vi.fn(() => Promise.resolve('{"nodes":[],"edges":[]}'));
  const canvas_service = new CanvasService(
    {
      ...create_canvas_tauri_adapter(),
      read_file: read_board,
      watched_board_status: () => Promise.resolve(null),
      read_camera: () => Promise.resolve(null),
    },
    stores.vault,
    stores.canvas,
    stores.op,
  );
  register_git_actions({
    canvas_service,
    canvas_store: stores.canvas,
    document_store: stores.document,
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: false,
      bootstrap_default_vault_path: null,
    },
  });

  return { registry, stores, services, canvas_service, read_board };
}

describe("register_git_actions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("git_init shows already-repo toast for no-op init", async () => {
    const { registry, services } = create_harness();
    services.git.init_repo.mockResolvedValue({ status: "already_repo" });

    await registry.execute(ACTION_IDS.git_init);

    expect(toast.info).toHaveBeenCalledWith(
      "Git repository is already initialized",
    );
  });

  it("git_commit_all delegates to service commit_all", async () => {
    const { registry, stores, services } = create_harness();
    stores.git.set_status("main", true, 1, false, false, null, 0, 0);

    await registry.execute(ACTION_IDS.git_commit_all);

    expect(services.git.commit_all).toHaveBeenCalledTimes(1);
  });

  it("git_open_history opens dialog and loads history for current note", async () => {
    const { registry, stores, services } = create_harness();
    stores.editor.set_open_note({
      meta: {
        id: as_note_path("notes/a.md"),
        path: as_note_path("notes/a.md"),
        name: "a.md",
        title: "a",
        blurb: "",
        mtime_ms: 0,
        ctime_ms: 0,
        size_bytes: 0,
        file_type: null,
      },
      markdown: as_markdown_text(""),
      buffer_id: "notes/a.md",
      is_dirty: false,
    });

    await registry.execute(ACTION_IDS.git_open_history);

    expect(stores.ui.version_history_dialog.open).toBe(true);
    expect(stores.ui.version_history_dialog.note_path).toBe("notes/a.md");
    expect(services.git.load_history).toHaveBeenCalledWith("notes/a.md", 20);
  });

  it("git_open_history does not reload when the same history dialog is already open", async () => {
    const { registry, stores, services } = create_harness();
    stores.editor.set_open_note({
      meta: {
        id: as_note_path("notes/a.md"),
        path: as_note_path("notes/a.md"),
        name: "a.md",
        title: "a",
        blurb: "",
        mtime_ms: 0,
        ctime_ms: 0,
        size_bytes: 0,
        file_type: null,
      },
      markdown: as_markdown_text(""),
      buffer_id: "notes/a.md",
      is_dirty: false,
    });
    stores.ui.version_history_dialog = {
      open: true,
      note_path: as_note_path("notes/a.md"),
    };
    stores.git.history_note_path = as_note_path("notes/a.md");

    await registry.execute(ACTION_IDS.git_open_history);

    expect(services.git.load_history).not.toHaveBeenCalled();
  });

  it("git_open_history does not reload while history is already loading", async () => {
    const { registry, stores, services } = create_harness();
    stores.editor.set_open_note({
      meta: {
        id: as_note_path("notes/a.md"),
        path: as_note_path("notes/a.md"),
        name: "a.md",
        title: "a",
        blurb: "",
        mtime_ms: 0,
        ctime_ms: 0,
        size_bytes: 0,
        file_type: null,
      },
      markdown: as_markdown_text(""),
      buffer_id: "notes/a.md",
      is_dirty: false,
    });
    stores.ui.version_history_dialog = {
      open: true,
      note_path: as_note_path("notes/a.md"),
    };
    stores.git.is_loading_history = true;

    await registry.execute(ACTION_IDS.git_open_history);

    expect(services.git.load_history).not.toHaveBeenCalled();
  });

  it("git_load_more_history delegates to service for the active note", async () => {
    const { registry, stores, services } = create_harness();
    stores.ui.version_history_dialog = {
      open: true,
      note_path: as_note_path("notes/a.md"),
    };

    await registry.execute(ACTION_IDS.git_load_more_history);

    expect(services.git.load_more_history).toHaveBeenCalledWith(
      as_note_path("notes/a.md"),
      20,
    );
  });

  it("git_select_commit stores diff when commit has changes", async () => {
    const { registry, stores } = create_harness();
    stores.ui.version_history_dialog = {
      open: true,
      note_path: as_note_path("notes/a.md"),
    };
    stores.git.set_history(
      [
        {
          hash: "abc123",
          short_hash: "abc123",
          author: "me",
          timestamp_ms: 1,
          message: "update",
        },
      ],
      "notes/a.md",
    );

    await registry.execute(ACTION_IDS.git_select_commit, {
      hash: "abc123",
      short_hash: "abc123",
    });

    expect(stores.git.selected_commit?.hash).toBe("abc123");
    expect(stores.git.selected_diff).not.toBeNull();
    expect(stores.git.selected_file_content).toBeNull();
  });

  it("git_select_commit falls back to file content when diff is empty", async () => {
    const { registry, stores, services } = create_harness();
    services.git.get_diff.mockResolvedValue({
      additions: 0,
      deletions: 0,
      hunks: [],
    });
    services.git.get_file_at_commit.mockResolvedValue("# restored body");
    stores.ui.version_history_dialog = {
      open: true,
      note_path: as_note_path("notes/a.md"),
    };
    stores.git.set_history(
      [
        {
          hash: "def456",
          short_hash: "def456",
          author: "me",
          timestamp_ms: 1,
          message: "update",
        },
      ],
      "notes/a.md",
    );

    await registry.execute(ACTION_IDS.git_select_commit, {
      hash: "def456",
      short_hash: "def456",
    });

    expect(stores.git.selected_diff).toBeNull();
    expect(stores.git.selected_file_content).toBe("# restored body");
  });

  it("git_confirm_checkpoint trims description and closes dialog", async () => {
    const { registry, stores, services } = create_harness();
    stores.ui.checkpoint_dialog = {
      open: true,
      description: "  milestone  ",
    };

    await registry.execute(ACTION_IDS.git_confirm_checkpoint);

    expect(toast.loading).toHaveBeenCalledWith("Creating checkpoint commit...");
    expect(toast.success).toHaveBeenCalledWith("Checkpoint created", {
      id: "toast-id",
    });
    expect(services.git.create_checkpoint).toHaveBeenCalledWith("milestone");
    expect(stores.ui.checkpoint_dialog.open).toBe(false);
    expect(stores.ui.checkpoint_dialog.description).toBe("");
  });

  it("git_confirm_checkpoint shows init action when no repo", async () => {
    const { registry, stores, services } = create_harness();
    services.git.create_checkpoint.mockResolvedValue({ status: "no_repo" });
    stores.ui.checkpoint_dialog = {
      open: true,
      description: "milestone",
    };

    await registry.execute(ACTION_IDS.git_confirm_checkpoint);

    expect(toast.error).toHaveBeenCalledWith(
      "No git repository found",
      expect.objectContaining({
        id: "toast-id",
      }),
    );
    const call_args = vi.mocked(toast.error).mock.calls[0] as unknown[];
    const opts = call_args[1] as { action: { label: string } };
    expect(opts.action.label).toBe("Initialize");
  });

  async function open_board_history() {
    const h = create_harness();
    h.stores.vault.set_vault(create_test_vault());
    h.stores.git.set_enabled(true);
    const path = "boards/work.canvas";
    const tab = h.stores.tab.open_document_tab(path, "Work", "canvas");
    await h.canvas_service.open_canvas(tab.id, path);
    await h.registry.execute(ACTION_IDS.git_open_history);
    const commit = {
      hash: "abc123",
      short_hash: "abc123",
      message: "Board checkpoint",
      author: "me",
      timestamp_ms: 1,
    };
    h.stores.git.set_history([commit], path);
    const preview = '{"nodes":[],"edges":[],"version":1}';
    h.services.git.get_file_at_commit.mockResolvedValue(preview);
    await h.registry.execute(ACTION_IDS.git_select_commit, commit);
    return { ...h, path, tab, commit, preview };
  }

  it("opens history for the board, previews its JSON, and restores only that board", async () => {
    const h = await open_board_history();
    expect(h.stores.ui.version_history_dialog.note_path).toBe(h.path);
    expect(h.services.git.load_history).toHaveBeenCalledWith(h.path, 20);
    expect(h.stores.git.selected_file_content).toBe(h.preview);
    h.read_board.mockResolvedValue(h.preview);
    await h.registry.execute(ACTION_IDS.git_restore_version, h.commit);
    expect(h.services.git.restore_version).toHaveBeenCalledWith(
      h.path,
      h.commit.hash,
      '{"nodes":[],"edges":[]}',
    );
    expect(h.stores.canvas.get_state(h.tab.id)?.board?.base).toBe(h.preview);
    expect(h.services.note.open_note).not.toHaveBeenCalled();
  });

  it.each(["dirty", "stale", "watched", "source"] as const)(
    "refuses a board restore when the board becomes %s after opening history",
    async (change) => {
      const h = await open_board_history();
      if (change === "dirty") h.stores.canvas.set_dirty(h.tab.id, true);
      if (change === "stale")
        h.stores.canvas.set_canvas_data(
          h.tab.id,
          { nodes: [], edges: [] },
          '{"nodes":[],"edges":[],"new":true}',
        );
      if (change === "watched")
        h.stores.canvas.watched_board = { vaultId: "vault-1", path: h.path };
      if (change === "source")
        h.stores.document.set_viewer_state(h.tab.id, {
          tab_id: h.tab.id,
          file_path: h.path,
          file_type: "canvas",
          zoom: 1,
          scroll_top: 0,
          pdf_page: 1,
          cfi: null,
          html_view_mode: "safe",
          source_view: true,
          sheet_edit: false,
          load_status: "ready",
          error_message: null,
        });
      await h.registry.execute(ACTION_IDS.git_restore_version, h.commit);
      expect(h.services.git.restore_version).not.toHaveBeenCalled();
      expect(h.services.note.open_note).not.toHaveBeenCalled();
    },
  );

  it("git_restore_version force-reloads restored note and closes history", async () => {
    const { registry, stores, services } = create_harness();
    stores.ui.version_history_dialog = {
      open: true,
      note_path: as_note_path("notes/a.md"),
    };
    stores.tab.open_tab(as_note_path("notes/a.md"), "a");
    stores.editor.set_open_note({
      meta: {
        id: as_note_path("notes/a.md"),
        path: as_note_path("notes/a.md"),
        name: "a.md",
        title: "a",
        blurb: "",
        mtime_ms: 0,
        ctime_ms: 0,
        size_bytes: 0,
        file_type: null,
      },
      markdown: as_markdown_text("# old"),
      buffer_id: "notes/a.md",
      is_dirty: false,
    });

    await registry.execute(ACTION_IDS.git_restore_version, { hash: "abc123" });

    expect(services.git.restore_version).toHaveBeenCalledWith(
      as_note_path("notes/a.md"),
      "abc123",
    );
    expect(services.note.open_note).toHaveBeenCalledWith(
      as_note_path("notes/a.md"),
      false,
      {
        force_reload: true,
      },
    );
    expect(stores.ui.version_history_dialog.open).toBe(false);
    expect(stores.ui.version_history_dialog.note_path).toBeNull();
  });

  it("git_add_remote opens dialog when no remote exists", async () => {
    const { registry, stores } = create_harness();

    await registry.execute(ACTION_IDS.git_add_remote);

    expect(stores.ui.add_remote_dialog).toEqual({
      open: true,
      url: "",
    });
  });

  it("git_add_remote shows info toast when remote already exists", async () => {
    const { registry, stores } = create_harness();
    stores.git.set_status("main", false, 0, true, false, null, 0, 0);

    await registry.execute(ACTION_IDS.git_add_remote);

    expect(toast.info).toHaveBeenCalledWith(
      "A git remote is already configured",
    );
    expect(stores.ui.add_remote_dialog.open).toBe(false);
  });

  it("git_confirm_add_remote trims url, submits, and closes dialog on success", async () => {
    const { registry, stores, services } = create_harness();
    stores.ui.add_remote_dialog = {
      open: true,
      url: "  git@github.com:carbide/repo.git  ",
    };

    await registry.execute(ACTION_IDS.git_confirm_add_remote);

    expect(services.git.add_remote).toHaveBeenCalledWith(
      "git@github.com:carbide/repo.git",
    );
    expect(stores.ui.add_remote_dialog).toEqual({
      open: false,
      url: "",
    });
    expect(toast.success).toHaveBeenCalledWith("Remote added", {
      id: "toast-id",
    });
  });

  it("git_update_remote_url updates the dialog input state", async () => {
    const { registry, stores } = create_harness();

    await registry.execute(
      ACTION_IDS.git_update_remote_url,
      "git@github.com:carbide/repo.git",
    );

    expect(stores.ui.add_remote_dialog.url).toBe(
      "git@github.com:carbide/repo.git",
    );
  });

  it("git_confirm_add_remote keeps dialog open on failure", async () => {
    const { registry, stores, services } = create_harness();
    services.git.add_remote.mockResolvedValue({
      success: false,
      message: null,
      error: "remote failed",
    });
    stores.ui.add_remote_dialog = {
      open: true,
      url: "git@github.com:carbide/repo.git",
    };

    await registry.execute(ACTION_IDS.git_confirm_add_remote);

    expect(stores.ui.add_remote_dialog.open).toBe(true);
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't add the remote",
      expect.objectContaining({ id: "toast-id", description: "remote failed" }),
    );
  });

  it("git_cancel_add_remote resets dialog state", async () => {
    const { registry, stores } = create_harness();
    stores.ui.add_remote_dialog = {
      open: true,
      url: "git@github.com:carbide/repo.git",
    };

    await registry.execute(ACTION_IDS.git_cancel_add_remote);

    expect(stores.ui.add_remote_dialog).toEqual({
      open: false,
      url: "",
    });
  });

  it("git_fetch delegates to service and shows success toast", async () => {
    const { registry, services } = create_harness();

    await registry.execute(ACTION_IDS.git_fetch);

    expect(services.git.fetch_remote).toHaveBeenCalledTimes(1);
    expect(toast.success).toHaveBeenCalledWith("Fetched successfully", {
      id: "toast-id",
    });
  });

  it("git_request_discard only opens the dialog, never discards", async () => {
    const { registry, stores, services } = create_harness();

    await registry.execute(ACTION_IDS.git_request_discard, {
      file_path: "notes/a.md",
    });

    expect(stores.ui.discard_changes_dialog).toEqual({
      open: true,
      paths: ["notes/a.md"],
    });
    expect(services.git.discard_file).not.toHaveBeenCalled();
    expect(services.git.discard_all).not.toHaveBeenCalled();
  });

  it("git_request_discard_all stages every unstaged path for confirmation", async () => {
    const { registry, stores, services } = create_harness();
    stores.git.set_status("main", true, 2, false, false, null, 0, 0, [
      { path: "a.md", status: "modified" },
      { path: "b.md", status: "untracked" },
    ]);
    stores.git.stage_file("a.md");

    await registry.execute(ACTION_IDS.git_request_discard_all);

    expect(stores.ui.discard_changes_dialog).toEqual({
      open: true,
      paths: ["b.md"],
    });
    expect(services.git.discard_all).not.toHaveBeenCalled();
  });

  it("git_request_discard_all does nothing when there is nothing to discard", async () => {
    const { registry, stores } = create_harness();

    await registry.execute(ACTION_IDS.git_request_discard_all);

    expect(stores.ui.discard_changes_dialog.open).toBe(false);
  });

  it("git_cancel_discard clears the pending selection without discarding", async () => {
    const { registry, stores, services } = create_harness();
    stores.ui.discard_changes_dialog = { open: true, paths: ["notes/a.md"] };

    await registry.execute(ACTION_IDS.git_cancel_discard);

    expect(stores.ui.discard_changes_dialog).toEqual({
      open: false,
      paths: [],
    });
    expect(services.git.discard_file).not.toHaveBeenCalled();
  });

  it("git_confirm_discard is a no-op without a pending selection", async () => {
    const { registry, services } = create_harness();

    await registry.execute(ACTION_IDS.git_confirm_discard);

    expect(services.git.discard_file).not.toHaveBeenCalled();
    expect(services.git.discard_all).not.toHaveBeenCalled();
  });

  it("git_confirm_discard reloads the open note from HEAD", async () => {
    const { registry, stores, services } = create_harness();
    stores.ui.discard_changes_dialog = { open: true, paths: ["notes/a.md"] };
    stores.tab.open_tab(as_note_path("notes/a.md"), "a");

    await registry.execute(ACTION_IDS.git_confirm_discard);

    expect(services.git.discard_file).toHaveBeenCalledWith("notes/a.md");
    expect(services.editor.close_buffer).toHaveBeenCalledWith(
      as_note_path("notes/a.md"),
    );
    expect(services.note.open_note).toHaveBeenCalledWith(
      as_note_path("notes/a.md"),
      false,
      { force_reload: true, cleanup_if_missing: true },
    );
    expect(stores.ui.discard_changes_dialog.open).toBe(false);
  });

  it("git_confirm_discard drops the tab when the discarded file is gone", async () => {
    const { registry, stores, services } = create_harness();
    services.note.open_note.mockResolvedValue({ status: "not_found" });
    stores.ui.discard_changes_dialog = { open: true, paths: ["notes/new.md"] };
    stores.tab.open_tab(as_note_path("notes/new.md"), "new");
    stores.editor.set_open_note(
      create_open_note_state(create_test_note("notes/new", "new")),
    );
    services.tab.remove_tab.mockImplementation(
      (path: ReturnType<typeof as_note_path>) =>
        stores.tab.remove_tab_by_path(path),
    );

    await registry.execute(ACTION_IDS.git_confirm_discard);

    expect(services.note.clear_open_note).toHaveBeenCalledTimes(1);
    expect(services.tab.remove_tab).toHaveBeenCalledWith(
      as_note_path("notes/new.md"),
    );
  });

  it("git_confirm_discard leaves unopened files alone", async () => {
    const { registry, stores, services } = create_harness();
    stores.ui.discard_changes_dialog = { open: true, paths: ["notes/a.md"] };

    await registry.execute(ACTION_IDS.git_confirm_discard);

    expect(services.git.discard_file).toHaveBeenCalledWith("notes/a.md");
    expect(services.note.open_note).not.toHaveBeenCalled();
  });

  it("git_confirm_discard closes the diff viewer showing a discarded file", async () => {
    const { registry, stores } = create_harness();
    stores.ui.discard_changes_dialog = { open: true, paths: ["notes/a.md"] };
    stores.ui.diff_viewer_dialog = { open: true, file_path: "notes/a.md" };

    await registry.execute(ACTION_IDS.git_confirm_discard);

    expect(stores.ui.diff_viewer_dialog).toEqual({
      open: false,
      file_path: null,
    });
  });

  it("git_confirm_discard routes a multi-file selection through discard_all", async () => {
    const { registry, stores, services } = create_harness();
    stores.ui.discard_changes_dialog = {
      open: true,
      paths: ["a.md", "b.md"],
    };

    await registry.execute(ACTION_IDS.git_confirm_discard);

    expect(services.git.discard_all).toHaveBeenCalledWith(["a.md", "b.md"]);
    expect(toast.success).toHaveBeenCalledWith("Discarded changes to 2 files", {
      id: "toast-id",
    });
  });

  it("git_confirm_discard surfaces a failure and reloads nothing", async () => {
    const { registry, stores, services } = create_harness();
    services.git.discard_file.mockResolvedValue({
      status: "failed",
      error: "notes/a.md has unresolved merge conflicts.",
    });
    stores.ui.discard_changes_dialog = { open: true, paths: ["notes/a.md"] };
    stores.tab.open_tab(as_note_path("notes/a.md"), "a");

    await registry.execute(ACTION_IDS.git_confirm_discard);

    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't discard changes",
      expect.objectContaining({
        id: "toast-id",
        description: "notes/a.md has unresolved merge conflicts.",
      }),
    );
    expect(services.note.open_note).not.toHaveBeenCalled();
  });

  it("git_open_history_at_commit opens the dialog, loads history, then selects the commit", async () => {
    const { registry, stores, services } = create_harness();
    const note = create_test_note("a", "A");
    stores.editor.set_open_note(create_open_note_state(note));
    const order: string[] = [];
    services.git.load_history.mockImplementation(async () => {
      order.push("load_history");
    });
    const select = vi.fn(async () => {
      order.push("select");
    });
    registry.register({
      id: ACTION_IDS.git_select_commit,
      label: "stub",
      execute: select,
    });

    await registry.execute(ACTION_IDS.git_open_history_at_commit, {
      hash: "abc",
      short_hash: "ab",
    });

    expect(stores.ui.version_history_dialog.open).toBe(true);
    expect(order).toEqual(["load_history", "select"]);
    expect(select).toHaveBeenCalledWith({ hash: "abc", short_hash: "ab" });
  });

  it("git_open_history_at_commit ignores a payload without a hash", async () => {
    const { registry, stores } = create_harness();
    await registry.execute(ACTION_IDS.git_open_history_at_commit, {});
    expect(stores.ui.version_history_dialog.open).toBe(false);
  });

  it.each([
    [ACTION_IDS.git_pull, "pull"],
    [ACTION_IDS.git_sync, "sync"],
  ] as const)(
    "%s that conflicts offers to show the conflicts",
    async (action_id, method) => {
      const { registry, stores, services } = create_harness();
      services.git[method].mockImplementation(() => {
        stores.git.changed_files = [{ path: "a.md", status: "conflicted" }];
        return Promise.resolve({
          success: false,
          message: null,
          error: "cause",
        });
      });
      const show_view = vi.spyOn(stores.ui, "show_view");

      await registry.execute(action_id);

      const [title, options] = vi.mocked(toast.error).mock.lastCall ?? [];
      expect(title).toBe("The pull has conflicts");
      const action = options?.action as { label: string; onClick: () => void };
      expect(action.label).toBe("Show conflicts");
      action.onClick();
      await vi.waitFor(() => {
        expect(show_view).toHaveBeenCalledWith("source_control");
      });
    },
  );

  it("git_resolve_conflict reloads the note that it rewrote", async () => {
    const { registry, stores, services } = create_harness();
    const note = create_test_note("a", "A");
    stores.editor.set_open_note(create_open_note_state(note));

    await registry.execute(ACTION_IDS.git_resolve_conflict, {
      file_path: note.path,
      version: "theirs",
    });

    expect(services.git.resolve_conflict).toHaveBeenCalledWith(
      note.path,
      "theirs",
    );
    expect(services.note.open_note).toHaveBeenCalledWith(note.path, false, {
      force_reload: true,
      cleanup_if_missing: true,
    });
  });

  it.each(["mine", "theirs"] as const)(
    "git_resolve_conflict asks before it drops unsaved text to keep %s",
    async (version) => {
      const { registry, stores, services } = create_harness();
      const note = create_test_note("a", "A");
      stores.editor.set_open_note({
        ...create_open_note_state(note),
        is_dirty: true,
      });

      await registry.execute(ACTION_IDS.git_resolve_conflict, {
        file_path: note.path,
        version,
      });

      expect(services.git.resolve_conflict).not.toHaveBeenCalled();
      expect(services.editor.close_buffer).not.toHaveBeenCalled();
      const [title, options] = vi.mocked(toast.warning).mock.calls[0] ?? [];
      expect(title).toBe("a.md has unsaved text");
      const action = options?.action as {
        label: string;
        onClick: (event: MouseEvent) => void;
      };
      expect(action.label).toBe(`Discard and keep ${version}`);

      action.onClick({} as MouseEvent);

      await vi.waitFor(() => {
        expect(services.note.open_note).toHaveBeenCalled();
      });
      expect(services.git.resolve_conflict).toHaveBeenCalledWith(
        note.path,
        version,
      );
    },
  );

  it("git_resolve_conflict asks for a background tab with unsaved text", async () => {
    const { registry, stores, services } = create_harness();
    const tab = stores.tab.open_tab(as_note_path("a.md"), "a");
    stores.tab.set_dirty(tab.id, true);

    await registry.execute(ACTION_IDS.git_resolve_conflict, {
      file_path: "a.md",
      version: "mine",
    });

    expect(services.git.resolve_conflict).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledTimes(1);
  });

  it("git_resolve_conflict ignores an unknown version", async () => {
    const { registry, services } = create_harness();
    await registry.execute(ACTION_IDS.git_resolve_conflict, {
      file_path: "a.md",
      version: "ours",
    });
    expect(services.git.resolve_conflict).not.toHaveBeenCalled();
  });

  it("git_mark_resolved refuses a note with unsaved edits", async () => {
    const { registry, stores, services } = create_harness();
    const note = create_test_note("a", "A");
    stores.editor.set_open_note({
      ...create_open_note_state(note),
      is_dirty: true,
    });

    await registry.execute(ACTION_IDS.git_mark_resolved, {
      file_path: note.path,
    });

    expect(services.git.mark_resolved).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith(
      "Save the file before you mark it as resolved",
    );
  });

  it("git_open_conflict opens a clean note in source mode without a flush", async () => {
    const { registry, stores } = create_harness();
    const note = create_test_note("a", "A");
    stores.editor.set_open_note(create_open_note_state(note));
    const toggle = vi.fn();
    const modes_at_open: string[] = [];
    registry.register({
      id: ACTION_IDS.editor_toggle_mode,
      label: "stub",
      execute: toggle,
    });
    registry.register({
      id: ACTION_IDS.note_open,
      label: "stub",
      execute: () => {
        modes_at_open.push(stores.editor.editor_mode);
      },
    });

    await registry.execute(ACTION_IDS.git_open_conflict, {
      file_path: note.path,
    });

    expect(modes_at_open).toEqual(["source"]);
    expect(toggle).not.toHaveBeenCalled();
  });

  it("git_open_conflict leaves read-only mode for source mode", async () => {
    const { registry, stores, services } = create_harness();
    const note = create_test_note("a", "A");
    stores.editor.set_open_note(create_open_note_state(note));
    stores.editor.set_editor_mode("read_only");
    const modes_at_open: string[] = [];
    registry.register({
      id: ACTION_IDS.note_open,
      label: "stub",
      execute: () => {
        modes_at_open.push(stores.editor.editor_mode);
      },
    });

    await registry.execute(ACTION_IDS.git_open_conflict, {
      file_path: note.path,
    });

    expect(modes_at_open).toEqual(["source"]);
    expect(services.editor.set_editable).toHaveBeenCalledWith(true);
  });

  it("git_open_conflict opens the note in the first pane, which has a source mode", async () => {
    const { registry, stores } = create_harness();
    stores.tab.open_tab(as_note_path("first.md"), "first");
    stores.tab.open_tab(as_note_path("a.md"), "a", "secondary");
    expect(stores.tab.active_pane).toBe("secondary");
    const panes_at_open: string[] = [];
    registry.register({
      id: ACTION_IDS.note_open,
      label: "stub",
      execute: () => {
        panes_at_open.push(stores.tab.active_pane);
      },
    });

    await registry.execute(ACTION_IDS.git_open_conflict, { file_path: "a.md" });

    expect(panes_at_open).toEqual(["primary"]);
  });

  it("git_open_conflict flushes another open note before it changes the mode", async () => {
    const { registry, stores } = create_harness();
    stores.editor.set_open_note(
      create_open_note_state(create_test_note("other", "Other")),
    );
    const order: string[] = [];
    registry.register({
      id: ACTION_IDS.editor_toggle_mode,
      label: "stub",
      execute: () => {
        order.push("toggle");
      },
    });
    registry.register({
      id: ACTION_IDS.note_open,
      label: "stub",
      execute: () => {
        order.push("open");
      },
    });

    await registry.execute(ACTION_IDS.git_open_conflict, { file_path: "a.md" });

    expect(order).toEqual(["toggle", "open"]);
  });

  it.each([
    [ACTION_IDS.git_finish_pull, "finish_pull", "Couldn't finish the pull"],
    [ACTION_IDS.git_cancel_pull, "cancel_pull", "Couldn't cancel the pull"],
  ] as const)("%s shows why it failed", async (action_id, method, title) => {
    const { registry, services } = create_harness();
    services.git[method].mockResolvedValue({ status: "failed", error: "why" });

    await registry.execute(action_id);

    expect(toast.error).toHaveBeenCalledWith(
      title,
      expect.objectContaining({ id: "toast-id", description: "why" }),
    );
  });

  it.each([
    [ACTION_IDS.git_pull, "pull"],
    [ACTION_IDS.git_push, "push"],
  ] as const)(
    "%s starts after a failure and while another git operation runs",
    async (action_id, method) => {
      const { registry, stores, services } = create_harness();

      stores.git.set_sync_status("error");
      await registry.execute(action_id);
      stores.git.set_sync_status("committing");
      await registry.execute(action_id);

      expect(services.git[method]).toHaveBeenCalledTimes(2);
    },
  );

  it.each([
    [ACTION_IDS.git_pull, "pull"],
    [ACTION_IDS.git_push, "push"],
  ] as const)(
    "%s points to the pull that is not finished",
    async (action_id, method) => {
      const { registry, stores, services } = create_harness();
      stores.git.set_pull_in_progress("merge");

      await registry.execute(action_id);

      expect(services.git[method]).not.toHaveBeenCalled();
      const [title, options] = vi.mocked(toast.error).mock.lastCall ?? [];
      expect(title).toBe("The last pull is not finished");
      expect(options?.action).toMatchObject({ label: "Open Source Control" });
    },
  );

  it("git_pull runs when the pull was finished outside the app", async () => {
    const { registry, stores, services } = create_harness();
    stores.git.set_pull_in_progress("merge");
    services.git.refresh_status.mockImplementation(() => {
      stores.git.set_pull_in_progress(null);
      return Promise.resolve();
    });

    await registry.execute(ACTION_IDS.git_pull);

    expect(services.git.pull).toHaveBeenCalledTimes(1);
  });
});

describe("git actions when the vault changes before the result", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function create_vault_harness() {
    const harness = create_harness();
    const { stores } = harness;
    stores.vault.set_vault(create_test_vault());
    const open_other_vault = () => {
      stores.vault.set_vault(
        create_test_vault({
          id: as_vault_id("other"),
          path: as_vault_path("/other"),
        }),
      );
      stores.git.reset();
      stores.ui.reset_for_new_vault();
      stores.editor.set_open_note({
        ...create_open_note_state(create_test_note("a", "A")),
        is_dirty: true,
      });
    };
    return { ...harness, open_other_vault };
  }

  type Harness = ReturnType<typeof create_vault_harness>;

  const rewrites: [string, (h: Harness) => Promise<unknown>][] = [
    [
      "discard",
      (h) => {
        h.services.git.discard_file.mockImplementation((path: string) => {
          h.open_other_vault();
          return Promise.resolve({ status: "discarded", paths: [path] });
        });
        h.stores.ui.discard_changes_dialog = { open: true, paths: ["a.md"] };
        return h.registry.execute(ACTION_IDS.git_confirm_discard);
      },
    ],
    [
      "keep mine",
      (h) => {
        h.services.git.resolve_conflict.mockImplementation(() => {
          h.open_other_vault();
          return Promise.resolve({ status: "done" });
        });
        return h.registry.execute(ACTION_IDS.git_resolve_conflict, {
          file_path: "a.md",
          version: "mine",
        });
      },
    ],
    [
      "restore version",
      (h) => {
        h.services.git.restore_version.mockImplementation(() => {
          h.open_other_vault();
          return Promise.resolve();
        });
        h.stores.ui.version_history_dialog = {
          open: true,
          note_path: as_note_path("a.md"),
        };
        return h.registry.execute(ACTION_IDS.git_restore_version, {
          hash: "sha",
        });
      },
    ],
  ];

  it.each(rewrites)(
    "%s keeps the unsaved note of the same name in the new vault",
    async (_name, run) => {
      const harness = create_vault_harness();

      await run(harness);

      expect(harness.services.editor.close_buffer).not.toHaveBeenCalled();
      expect(harness.services.note.open_note).not.toHaveBeenCalled();
    },
  );

  it("the button to discard unsaved text does nothing in another vault", async () => {
    const { registry, stores, services, open_other_vault } =
      create_vault_harness();
    stores.editor.set_open_note({
      ...create_open_note_state(create_test_note("a", "A")),
      is_dirty: true,
    });
    await registry.execute(ACTION_IDS.git_resolve_conflict, {
      file_path: "a.md",
      version: "mine",
    });
    const [, options] = vi.mocked(toast.warning).mock.calls[0] ?? [];
    const action = options?.action as {
      label: string;
      onClick: (event: MouseEvent) => void;
    };

    open_other_vault();
    action.onClick({} as MouseEvent);

    expect(services.git.resolve_conflict).not.toHaveBeenCalled();
  });

  it("the button to initialize does nothing in another vault", async () => {
    const { registry, stores, services, open_other_vault } =
      create_vault_harness();
    services.git.create_checkpoint.mockResolvedValue({ status: "no_repo" });
    stores.ui.checkpoint_dialog = { open: true, description: "x" };
    await registry.execute(ACTION_IDS.git_confirm_checkpoint);
    const [, options] = vi.mocked(toast.error).mock.calls[0] ?? [];
    const action = options?.action as {
      label: string;
      onClick: (event: MouseEvent) => void;
    };

    open_other_vault();
    action.onClick({} as MouseEvent);

    expect(services.git.init_repo).not.toHaveBeenCalled();
  });

  it.each([
    [ACTION_IDS.git_pull, "pull"],
    [ACTION_IDS.git_push, "push"],
  ] as const)(
    "%s does not run in a vault that opened during the check",
    async (action_id, method) => {
      const { registry, stores, services, open_other_vault } =
        create_vault_harness();
      stores.git.set_pull_in_progress("merge");
      services.git.refresh_status.mockImplementation(() => {
        open_other_vault();
        return Promise.resolve();
      });

      await registry.execute(action_id);

      expect(services.git[method]).not.toHaveBeenCalled();
      expect(toast.error).not.toHaveBeenCalled();
    },
  );

  it("a failed pull does not point to the conflicts of the new vault", async () => {
    const { registry, stores, services, open_other_vault } =
      create_vault_harness();
    services.git.pull.mockImplementation(() => {
      open_other_vault();
      stores.git.set_pull_in_progress("merge");
      return Promise.resolve({ success: false, message: null, error: "why" });
    });

    await registry.execute(ACTION_IDS.git_pull);

    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't pull",
      expect.objectContaining({ description: "why" }),
    );
  });

  it("a file diff and a commit preview stay out of the new vault", async () => {
    const { registry, stores, services, open_other_vault } =
      create_vault_harness();
    const diff = { additions: 1, deletions: 0, hunks: [] };
    const get_working_diff = vi.fn(() => {
      open_other_vault();
      stores.ui.diff_viewer_dialog = { open: true, file_path: "a.md" };
      return Promise.resolve(diff);
    });
    Object.assign(services.git, { get_working_diff });
    await registry.execute(ACTION_IDS.git_open_diff, { file_path: "a.md" });
    expect(stores.git.working_diff).toBeNull();

    stores.vault.set_vault(create_test_vault());
    services.git.get_diff.mockImplementation(() => {
      open_other_vault();
      return Promise.resolve(diff);
    });
    await registry.execute(ACTION_IDS.git_select_commit, { hash: "sha" });
    expect(stores.git.selected_diff).toBeNull();
  });
});
