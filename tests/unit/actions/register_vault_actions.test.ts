import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";

vi.mock("svelte-sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
  },
}));
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_vault_actions } from "$lib/features/vault/application/vault_actions";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { VaultStore } from "$lib/features/vault/state/vault_store.svelte";
import { NotesStore } from "$lib/features/note/state/note_store.svelte";
import { EditorStore } from "$lib/features/editor/state/editor_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { SearchStore } from "$lib/features/search/state/search_store.svelte";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { GitStore } from "$lib/features/git/state/git_store.svelte";
import { BasesStore } from "$lib/features/bases/state/bases_store.svelte";
import { TaskStore } from "$lib/features/task/state/task_store.svelte";
import { GraphStore } from "$lib/features/graph";
import { OutlineStore } from "$lib/features/outline";
import { ParsedNoteCache } from "$lib/features/note/state/parsed_note_cache.svelte";
import { ReferenceStore } from "$lib/features/reference/state/reference_store.svelte";
import { DEFAULT_EDITOR_SETTINGS } from "$lib/shared/types/editor_settings";
import { as_vault_id, as_vault_path } from "$lib/shared/types/ids";
import {
  create_open_note_state,
  create_test_note,
  create_test_vault,
} from "../helpers/test_fixtures";

function create_vault_actions_harness() {
  const registry = new ActionRegistry();
  const execute_open_dashboard = vi.fn();
  const stores = {
    ui: new UIStore(),
    vault: new VaultStore(),
    notes: new NotesStore(),
    editor: new EditorStore(),
    op: new OpStore(),
    search: new SearchStore(),
    tab: new TabStore(),
    git: new GitStore(),
    bases: new BasesStore(),
    task: new TaskStore(),
    graph: new GraphStore(),
    outline: new OutlineStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    assistant_proposals: new AssistantProposalStore(),
  };

  const services = {
    reference: {},
    vault: {
      choose_vault_path: vi.fn(),
      change_vault_by_path: vi.fn(),
      change_vault_by_id: vi.fn().mockResolvedValue({
        status: "failed",
        error: "switch blocked",
      }),
      select_pinned_vault_by_slot: vi.fn(),
      remove_vault_from_registry: vi.fn(),
      toggle_vault_pin: vi.fn(),
      rebuild_index: vi.fn().mockResolvedValue({ status: "success" }),
      rebuild_embeddings: vi.fn().mockResolvedValue({ status: "success" }),
      sync_index: vi.fn().mockResolvedValue({ status: "success" }),
      reset_change_operation: vi.fn(),
      apply_opened_vault: vi.fn().mockResolvedValue(undefined),
    },
    note: {
      save_note: vi.fn().mockResolvedValue({
        status: "saved",
        saved_path: "docs/current.md",
      }),
      write_note_content: vi.fn().mockResolvedValue(undefined),
      create_new_note: vi.fn(),
      secondary_open_note: vi.fn().mockReturnValue(null),
      skip_mtime_guard: vi.fn(),
    },
    document: {
      save: vi.fn().mockResolvedValue(undefined),
    },
    folder: {},
    settings: {},
    search: {},
    editor: { flush: vi.fn() },
    clipboard: {},
    shell: {},
    git: {
      get_git_info_for_path: vi.fn().mockResolvedValue(null),
    },
    tab: {
      load_tabs: vi.fn().mockResolvedValue(null),
      restore_tabs: vi.fn().mockResolvedValue(undefined),
      save_tabs: vi.fn().mockResolvedValue(undefined),
      clear_conflict: vi.fn(),
      mark_conflict: vi.fn(),
    },
  };

  register_vault_actions({
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
  });

  registry.register({
    id: ACTION_IDS.ui_open_vault_dashboard,
    label: "Open Vault Dashboard",
    execute: execute_open_dashboard,
  });

  registry.register({
    id: ACTION_IDS.folder_refresh_tree,
    label: "Refresh Folder Tree",
    execute: async () => {},
  });

  const execute_settings_save = vi.fn();
  registry.register({
    id: ACTION_IDS.settings_save,
    label: "Save Settings",
    execute: execute_settings_save,
  });

  registry.register({
    id: ACTION_IDS.git_check_repo,
    label: "Check Git Repo",
    execute: async () => {},
  });

  return {
    registry,
    stores,
    services,
    execute_open_dashboard,
    execute_settings_save,
  };
}

describe("register_vault_actions", () => {
  it.each(["vault", "browse"] as const)(
    "drops the git state of the old vault before it opens a folder in %s mode",
    async (mode) => {
      const { registry, stores, services } = create_vault_actions_harness();
      stores.vault.set_vault(create_test_vault());
      stores.git.set_enabled(true);
      stores.git.changed_files = [{ path: "a.md", status: "conflicted" }];
      stores.git.set_pull_in_progress("merge");
      stores.git.set_sync_status("error");
      stores.git.set_error("The pull has conflicts");
      const next = create_test_vault({ id: as_vault_id("vault-next"), mode });
      services.vault.change_vault_by_id.mockImplementation(() => {
        stores.vault.set_vault(next);
        return Promise.resolve({
          status: "opened",
          editor_settings: DEFAULT_EDITOR_SETTINGS,
          opened_from_vault_switch: true,
          root_total_count: 0,
        });
      });

      await registry.execute(ACTION_IDS.vault_select, next.id);

      expect(stores.git.enabled).toBe(false);
      expect(stores.git.conflict_count).toBe(0);
      expect(stores.git.pull_in_progress).toBeNull();
      expect(stores.git.sync_status).toBe("idle");
      expect(stores.git.error).toBeNull();
    },
  );

  it.each([
    ["a loaded settings draft", true, 1],
    ["no settings draft", false, 0],
  ])(
    "discards the draft one time before the vault changes with %s",
    async (_case, draft_loaded, times) => {
      const { registry, stores, services } = create_vault_actions_harness();
      const next = create_test_vault({ id: as_vault_id("vault-next") });
      const draft_at_close: boolean[] = [];
      registry.register({
        id: ACTION_IDS.settings_close,
        label: "Discard Settings Draft",
        execute: () => {
          draft_at_close.push(stores.ui.settings_dialog.draft_loaded);
        },
      });
      stores.ui.settings_dialog.draft_loaded = draft_loaded;
      services.vault.change_vault_by_id.mockResolvedValue({
        status: "opened",
        editor_settings: { ...DEFAULT_EDITOR_SETTINGS, autosave_delay_ms: 77 },
        opened_from_vault_switch: true,
        root_total_count: 0,
      });

      await registry.execute(ACTION_IDS.vault_select, next.id);

      expect(draft_at_close).toEqual(Array(times).fill(true));
      expect(stores.ui.settings_dialog.draft_loaded).toBe(false);
      expect(stores.ui.editor_settings.autosave_delay_ms).toBe(77);
    },
  );

  it("prompts before switching when current note has unsaved changes", async () => {
    const { registry, stores, services } = create_vault_actions_harness();
    const note = create_test_note("docs/current", "Current");
    stores.editor.set_open_note(create_open_note_state(note));
    stores.editor.set_dirty(note.id, true);

    const target_vault_id = as_vault_id("vault-next");
    stores.ui.change_vault.open = true;
    await registry.execute(ACTION_IDS.vault_select, target_vault_id);

    expect(stores.ui.change_vault.confirm_discard_open).toBe(true);
    expect(stores.ui.change_vault.open).toBe(false);
    expect(services.vault.change_vault_by_id).not.toHaveBeenCalled();

    await registry.execute(ACTION_IDS.vault_confirm_discard_change);

    expect(stores.ui.change_vault.confirm_discard_open).toBe(false);
    expect(services.vault.change_vault_by_id).toHaveBeenCalledWith(
      target_vault_id,
    );
  });

  it("cancels pending vault switch when discard confirm is dismissed", async () => {
    const { registry, stores, services } = create_vault_actions_harness();
    const note = create_test_note("docs/current", "Current");
    stores.editor.set_open_note(create_open_note_state(note));
    stores.editor.set_dirty(note.id, true);

    stores.ui.change_vault.open = true;
    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));
    expect(stores.ui.change_vault.confirm_discard_open).toBe(true);

    await registry.execute(ACTION_IDS.vault_cancel_discard_change);
    expect(stores.ui.change_vault.confirm_discard_open).toBe(false);
    expect(stores.ui.change_vault.open).toBe(true);

    await registry.execute(ACTION_IDS.vault_confirm_discard_change);
    expect(services.vault.change_vault_by_id).not.toHaveBeenCalled();
  });

  it("saves before switching when save-and-switch is confirmed", async () => {
    const { registry, stores, services } = create_vault_actions_harness();
    const note = create_test_note("docs/current", "Current");
    stores.editor.set_open_note(create_open_note_state(note));
    stores.editor.set_dirty(note.id, true);

    const target_vault_id = as_vault_id("vault-next");
    await registry.execute(ACTION_IDS.vault_select, target_vault_id);
    await registry.execute(ACTION_IDS.vault_confirm_save_change);

    expect(services.note.save_note).toHaveBeenCalledWith(null, true, "primary");
    expect(services.vault.change_vault_by_id).toHaveBeenCalledWith(
      target_vault_id,
    );
    expect(stores.ui.change_vault.confirm_discard_open).toBe(false);
  });

  it("keeps confirm dialog open with error when save fails", async () => {
    const { registry, stores, services } = create_vault_actions_harness();
    const note = create_test_note("docs/current", "Current");
    stores.editor.set_open_note(create_open_note_state(note));
    stores.editor.set_dirty(note.id, true);
    services.note.save_note = vi.fn().mockResolvedValue({
      status: "failed",
      error: "disk full",
    });

    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));
    await registry.execute(ACTION_IDS.vault_confirm_save_change);

    expect(services.vault.change_vault_by_id).not.toHaveBeenCalled();
    expect(stores.ui.change_vault.confirm_discard_open).toBe(true);
    expect(stores.ui.change_vault.error).toBe("disk full");
    expect(stores.ui.change_vault.is_loading).toBe(false);
  });

  it("keeps confirm dialog open and names the tab when a background tab save fails", async () => {
    const { registry, stores, services } = create_vault_actions_harness();
    const active_note = create_test_note("docs/active", "Active");
    const dirty_note = create_test_note("docs/dirty", "Dirty");

    stores.editor.set_open_note(create_open_note_state(active_note));
    stores.editor.set_dirty(active_note.id, true);
    stores.tab.open_tab(active_note.path, active_note.title);
    const dirty_tab = stores.tab.open_tab(dirty_note.path, dirty_note.title);
    stores.tab.set_cached_note(
      dirty_tab.id,
      create_open_note_state(dirty_note),
    );
    stores.tab.set_dirty(dirty_tab.id, true);
    stores.tab.activate_tab(active_note.path);
    services.note.write_note_content = vi
      .fn()
      .mockRejectedValue(new Error("disk full"));

    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));
    await registry.execute(ACTION_IDS.vault_confirm_save_change);

    expect(services.vault.change_vault_by_id).not.toHaveBeenCalled();
    expect(stores.ui.change_vault.confirm_discard_open).toBe(true);
    expect(stores.ui.change_vault.error).toBe(
      'Could not save "Dirty" before switching vault (failed).',
    );
    expect(stores.ui.change_vault.is_loading).toBe(false);
  });

  it("saves the live split-pane buffer instead of the cached snapshot", async () => {
    const { registry, stores, services } = create_vault_actions_harness();
    const primary_note = create_test_note("docs/primary", "Primary");
    const split_note = create_test_note("docs/split", "Split");

    stores.editor.set_open_note(create_open_note_state(primary_note));
    stores.tab.open_tab(primary_note.path, primary_note.title);
    const split_tab = stores.tab.open_tab(
      split_note.path,
      split_note.title,
      "secondary",
    );
    stores.tab.set_cached_note(
      split_tab.id,
      create_open_note_state(split_note, "stale disk text"),
    );
    stores.tab.set_dirty(split_tab.id, true);
    services.note.secondary_open_note = vi.fn().mockReturnValue({
      ...create_open_note_state(split_note, "live typed text"),
      is_dirty: true,
    });

    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));
    await registry.execute(ACTION_IDS.vault_confirm_save_change);

    expect(services.note.save_note).toHaveBeenCalledWith(
      null,
      true,
      "secondary",
      { raw: false },
    );
    expect(services.note.write_note_content).not.toHaveBeenCalled();
    expect(services.vault.change_vault_by_id).toHaveBeenCalledWith(
      as_vault_id("vault-next"),
    );
    const save_order = services.note.save_note.mock.invocationCallOrder[0];
    const change_order =
      services.vault.change_vault_by_id.mock.invocationCallOrder[0];
    expect(save_order).toBeLessThan(change_order as number);
  });

  it("saves a dirty background tab when the primary pane holds no note", async () => {
    const { registry, stores, services } = create_vault_actions_harness();
    const dirty_note = create_test_note("docs/dirty", "Dirty");

    const dirty_tab = stores.tab.open_tab(dirty_note.path, dirty_note.title);
    stores.tab.set_cached_note(
      dirty_tab.id,
      create_open_note_state(dirty_note, "unsaved text"),
    );
    stores.tab.set_dirty(dirty_tab.id, true);
    stores.tab.open_document_tab("/vault/a.pdf", "a.pdf", "pdf");
    services.note.save_note = vi.fn().mockResolvedValue({ status: "skipped" });

    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));
    await registry.execute(ACTION_IDS.vault_confirm_save_change);

    expect(services.note.write_note_content).toHaveBeenCalledWith(
      dirty_note.path,
      "unsaved text",
      dirty_note.mtime_ms,
    );
    expect(services.vault.change_vault_by_id).toHaveBeenCalledWith(
      as_vault_id("vault-next"),
    );
  });

  it("saves a dirty document tab through the document service", async () => {
    const { registry, stores, services } = create_vault_actions_harness();
    const doc_tab = stores.tab.open_document_tab("/vault/a.md", "a.md", "md");
    stores.tab.set_dirty(doc_tab.id, true);

    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));
    await registry.execute(ACTION_IDS.vault_confirm_save_change);

    expect(services.document.save).toHaveBeenCalledWith(doc_tab.id);
    expect(services.vault.change_vault_by_id).toHaveBeenCalledWith(
      as_vault_id("vault-next"),
    );
  });

  it("saves a dirty settings tab through the settings save action", async () => {
    const { registry, stores, services, execute_settings_save } =
      create_vault_actions_harness();
    const settings_tab = stores.tab.open_settings_tab("settings", "Settings");
    stores.tab.set_dirty(settings_tab.id, true);

    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));
    await registry.execute(ACTION_IDS.vault_confirm_save_change);

    expect(execute_settings_save).toHaveBeenCalled();
    expect(services.vault.change_vault_by_id).toHaveBeenCalledWith(
      as_vault_id("vault-next"),
    );
  });

  it.each([
    ["conflict", new Error("conflict: disk changed"), "conflict"],
    ["failed", new Error("disk full"), "failed"],
  ])(
    "keeps the dialog open and names the tab when a tab save is %s",
    async (_label, write_error, expected_result) => {
      const { registry, stores, services } = create_vault_actions_harness();
      const dirty_note = create_test_note("docs/dirty", "Dirty");
      stores.tab.open_tab("docs/first.md" as never, "First");
      const dirty_tab = stores.tab.open_tab(dirty_note.path, dirty_note.title);
      stores.tab.set_cached_note(
        dirty_tab.id,
        create_open_note_state(dirty_note),
      );
      stores.tab.set_dirty(dirty_tab.id, true);
      stores.tab.activate_tab("docs/first.md" as never);
      services.note.write_note_content = vi.fn().mockRejectedValue(write_error);

      await registry.execute(
        ACTION_IDS.vault_select,
        as_vault_id("vault-next"),
      );
      await registry.execute(ACTION_IDS.vault_confirm_save_change);

      expect(services.vault.change_vault_by_id).not.toHaveBeenCalled();
      expect(stores.ui.change_vault.confirm_discard_open).toBe(true);
      expect(stores.ui.change_vault.error).toBe(
        `Could not save "Dirty" before switching vault (${expected_result}).`,
      );
      expect(stores.tab.get_dirty_tabs().map((t) => t.id)).toContain(
        dirty_tab.id,
      );
      expect(stores.tab.get_cached_note(dirty_tab.id)?.markdown).toBe(
        "content",
      );
    },
  );

  it("keeps the dialog open without discarding a dirty background draft that needs a path", async () => {
    const { registry, stores, services } = create_vault_actions_harness();
    const draft = create_test_note("draft:untitled-1", "Untitled-1");
    const cached_draft = create_open_note_state(draft, "draft text");
    const draft_tab = stores.tab.open_tab(draft.path, draft.title);
    stores.tab.set_cached_note(draft_tab.id, cached_draft);
    stores.tab.set_dirty(draft_tab.id, true);
    stores.tab.open_tab("docs/first.md" as never, "First");

    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));
    await registry.execute(ACTION_IDS.vault_confirm_save_change);

    expect(services.vault.change_vault_by_id).not.toHaveBeenCalled();
    expect(stores.ui.change_vault.confirm_discard_open).toBe(true);
    expect(stores.ui.change_vault.is_loading).toBe(false);
    expect(stores.ui.change_vault.error).toBe(
      'Could not save "Untitled-1" before switching vault (needs_path).',
    );
    expect(stores.tab.get_dirty_tabs().map((t) => t.id)).toContain(
      draft_tab.id,
    );
    expect(stores.tab.get_cached_note(draft_tab.id)?.markdown).toBe(
      "draft text",
    );
    expect(services.note.write_note_content).not.toHaveBeenCalled();
  });

  it("marks selected vault unavailable when open fails with missing path", async () => {
    const { registry, stores, services } = create_vault_actions_harness();
    const target_vault_id = as_vault_id("vault-missing");
    stores.vault.set_recent_vaults([
      {
        id: target_vault_id,
        name: "Missing Vault",
        path: as_vault_path("/vault/missing"),
        created_at: 1,
        is_available: true,
        mode: "vault",
      },
    ]);

    services.vault.change_vault_by_id = vi.fn().mockResolvedValue({
      status: "failed",
      error:
        "A requested file or directory could not be found at the time an operation was processed.",
    });

    await registry.execute(ACTION_IDS.vault_select, target_vault_id);

    expect(stores.vault.recent_vaults[0]?.is_available).toBe(false);
  });

  it("opens vault dashboard after successful switch when enabled", async () => {
    const { registry, stores, services, execute_open_dashboard } =
      create_vault_actions_harness();

    stores.vault.set_vault({
      id: as_vault_id("vault-next"),
      name: "Next",
      path: as_vault_path("/vault/next"),
      created_at: 0,
      mode: "vault",
    });

    services.vault.change_vault_by_id = vi.fn().mockResolvedValue({
      status: "opened",
      editor_settings: {
        ...stores.ui.editor_settings,
        show_vault_dashboard_on_open: true,
      },
      opened_from_vault_switch: true,
    });

    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));

    expect(execute_open_dashboard).toHaveBeenCalledTimes(1);
  });

  it("does not open vault dashboard after successful switch when disabled", async () => {
    const { registry, stores, services, execute_open_dashboard } =
      create_vault_actions_harness();

    services.vault.change_vault_by_id = vi.fn().mockResolvedValue({
      status: "opened",
      editor_settings: {
        ...stores.ui.editor_settings,
        show_vault_dashboard_on_open: false,
      },
      opened_from_vault_switch: true,
    });

    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));

    expect(execute_open_dashboard).not.toHaveBeenCalled();
  });

  it("leaves the editor empty when a vault opens without restored tabs", async () => {
    const { registry, stores, services } = create_vault_actions_harness();

    services.tab.load_tabs = vi.fn().mockResolvedValue({
      tabs: [],
      active_tab_path: null,
    });
    services.vault.change_vault_by_id = vi.fn().mockImplementation(() => {
      stores.vault.set_vault({
        id: as_vault_id("vault-next"),
        name: "Next",
        path: as_vault_path("/vault/next"),
        created_at: 0,
        mode: "vault",
      });

      return {
        status: "opened",
        editor_settings: {
          ...stores.ui.editor_settings,
          show_vault_dashboard_on_open: false,
        },
        root_total_count: 0,
        opened_from_vault_switch: true,
      };
    });

    await registry.execute(ACTION_IDS.vault_select, as_vault_id("vault-next"));

    expect(services.note.create_new_note).not.toHaveBeenCalled();
    expect(stores.editor.open_note).toBeNull();
    expect(stores.tab.tabs).toEqual([]);
  });

  describe("vault_sync_index", () => {
    it("calls sync_index on the vault service", async () => {
      const { registry, stores, services } = create_vault_actions_harness();
      stores.vault.set_vault({
        id: as_vault_id("v1"),
        name: "Test",
        path: as_vault_path("/test"),
        created_at: 1,
        mode: "vault",
      });

      await registry.execute(ACTION_IDS.vault_sync_index);

      expect(services.vault.sync_index).toHaveBeenCalledTimes(1);
    });

    it("skips execution when no vault is open", async () => {
      const { registry, services } = create_vault_actions_harness();

      await registry.execute(ACTION_IDS.vault_sync_index);

      expect(services.vault.sync_index).not.toHaveBeenCalled();
    });

    it("is listed as available when a vault is open", () => {
      const { registry, stores } = create_vault_actions_harness();
      stores.vault.set_vault({
        id: as_vault_id("v1"),
        name: "Test",
        path: as_vault_path("/test"),
        created_at: 1,
        mode: "vault",
      });

      const available = registry.get_available();
      const sync_action = available.find(
        (a) => a.id === ACTION_IDS.vault_sync_index,
      );
      expect(sync_action).toBeDefined();
    });

    it("is not listed as available when no vault is open", () => {
      const { registry } = create_vault_actions_harness();

      const available = registry.get_available();
      const sync_action = available.find(
        (a) => a.id === ACTION_IDS.vault_sync_index,
      );
      expect(sync_action).toBeUndefined();
    });

    it("reports failure from sync_index without throwing", async () => {
      const { registry, stores, services } = create_vault_actions_harness();
      stores.vault.set_vault({
        id: as_vault_id("v1"),
        name: "Test",
        path: as_vault_path("/test"),
        created_at: 1,
        mode: "vault",
      });
      services.vault.sync_index = vi
        .fn()
        .mockResolvedValue({ status: "failed", error: "network error" });

      await registry.execute(ACTION_IDS.vault_sync_index);

      expect(services.vault.sync_index).toHaveBeenCalledTimes(1);
    });
  });

  describe("vault.open_switcher", () => {
    it("opens the vault dialog, which no side bar state can hide", async () => {
      const { registry, stores } = create_vault_actions_harness();
      stores.ui.change_vault = { ...stores.ui.change_vault, error: "old" };

      await registry.execute(ACTION_IDS.vault_open_switcher);

      expect(stores.ui.change_vault.open).toBe(true);
      expect(stores.ui.change_vault.error).toBeNull();
      expect(stores.ui.vault_switcher_open).toBe(false);
    });
  });

  describe("opening an unavailable vault again", () => {
    it("keeps the open vault and the row, and shows the error in the dialog", async () => {
      const { registry, stores, services } = create_vault_actions_harness();
      const current = create_test_vault({ id: as_vault_id("current") });
      const detached = create_test_vault({
        id: as_vault_id("detached"),
        is_available: false,
      });
      stores.vault.set_vault(current);
      stores.vault.set_recent_vaults([current, detached]);
      const error = "vault unavailable at path: /mnt/detached";
      services.vault.change_vault_by_id.mockResolvedValue({
        status: "failed",
        error,
      });
      await registry.execute(ACTION_IDS.vault_open_switcher);

      await registry.execute(ACTION_IDS.vault_select, detached.id);

      expect(stores.ui.change_vault).toMatchObject({
        open: true,
        is_loading: false,
        error,
      });
      expect(stores.vault.vault?.id).toBe("current");
      expect(
        stores.vault.recent_vaults.find((vault) => vault.id === detached.id)
          ?.is_available,
      ).toBe(false);
    });
  });

  describe("the welcome dialog", () => {
    it("stays open when its first step opens a vault", async () => {
      const { registry, stores, services } = create_vault_actions_harness();
      stores.ui.welcome_dialog = { open: true };
      services.vault.change_vault_by_id.mockResolvedValue({
        status: "opened",
        editor_settings: DEFAULT_EDITOR_SETTINGS,
        root_total_count: 0,
      });

      await registry.execute(ACTION_IDS.vault_select, as_vault_id("v1"));

      expect(services.tab.load_tabs).toHaveBeenCalled();
      expect(stores.ui.welcome_dialog.open).toBe(true);
    });
  });

  describe("vault.fetch_git_info_for_list", () => {
    it("fetches git info for each recent vault and caches it", async () => {
      const { registry, stores, services } = create_vault_actions_harness();
      const vault_a = {
        id: as_vault_id("a"),
        name: "A",
        path: as_vault_path("/a"),
        created_at: 1,
        mode: "vault" as const,
      };
      const vault_b = {
        id: as_vault_id("b"),
        name: "B",
        path: as_vault_path("/b"),
        created_at: 2,
        mode: "vault" as const,
      };
      stores.vault.set_recent_vaults([vault_a, vault_b]);

      services.git.get_git_info_for_path = vi
        .fn()
        .mockImplementation((path: string) => {
          if (path === "/a")
            return Promise.resolve({ branch: "main", is_dirty: false });
          return Promise.resolve(null);
        });

      await registry.execute(ACTION_IDS.vault_fetch_git_info_for_list);

      expect(stores.vault.get_vault_git_info(as_vault_id("a"))).toEqual({
        branch: "main",
        is_dirty: false,
      });
      expect(stores.vault.get_vault_git_info(as_vault_id("b"))).toBeUndefined();
    });

    it("skips vaults already in the cache", async () => {
      const { registry, stores, services } = create_vault_actions_harness();
      const vault_a = {
        id: as_vault_id("a"),
        name: "A",
        path: as_vault_path("/a"),
        created_at: 1,
        mode: "vault" as const,
      };
      stores.vault.set_recent_vaults([vault_a]);
      stores.vault.set_vault_git_info(as_vault_id("a"), {
        branch: "cached",
        is_dirty: false,
      });

      await registry.execute(ACTION_IDS.vault_fetch_git_info_for_list);

      expect(services.git.get_git_info_for_path).not.toHaveBeenCalled();
      expect(stores.vault.get_vault_git_info(as_vault_id("a"))?.branch).toBe(
        "cached",
      );
    });
  });
});

describe("vault index and embedding feedback", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function make_vault_mode_harness() {
    const harness = create_vault_actions_harness();
    harness.stores.vault.set_vault({
      id: as_vault_id("vault-a"),
      name: "Vault A",
      path: as_vault_path("/vault/a"),
      created_at: 1,
      mode: "vault",
    });
    return harness;
  }

  it("toasts info when reindex is skipped because indexing is active", async () => {
    const { registry, services } = make_vault_mode_harness();
    services.vault.rebuild_index = vi
      .fn()
      .mockResolvedValue({ status: "skipped" });

    await registry.execute(ACTION_IDS.vault_reindex);

    expect(toast.info).toHaveBeenCalledWith("Indexing already in progress");
  });

  it("toasts success when reindex completes", async () => {
    const { registry } = make_vault_mode_harness();

    await registry.execute(ACTION_IDS.vault_reindex);

    expect(toast.success).toHaveBeenCalledWith("Vault index rebuilt");
  });

  it("toasts the error when reindex fails", async () => {
    const { registry, services } = make_vault_mode_harness();
    services.vault.rebuild_index = vi
      .fn()
      .mockResolvedValue({ status: "failed", error: "boom" });

    await registry.execute(ACTION_IDS.vault_reindex);

    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't rebuild the vault index",
      expect.objectContaining({ description: "boom" }),
    );
  });

  it("drives embedding rebuild toasts from the run result", async () => {
    const { registry, services } = make_vault_mode_harness();

    await registry.execute(ACTION_IDS.vault_rebuild_embeddings);

    expect(services.vault.rebuild_embeddings).toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith("Rebuilding embeddings…");
    expect(toast.success).toHaveBeenCalledWith(
      "Embedding index rebuild complete",
    );
  });

  it("toasts the error when the embedding rebuild fails", async () => {
    const { registry, services } = make_vault_mode_harness();
    services.vault.rebuild_embeddings = vi
      .fn()
      .mockResolvedValue({ status: "failed", error: "model unavailable" });

    await registry.execute(ACTION_IDS.vault_rebuild_embeddings);

    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't rebuild the embedding index",
      expect.objectContaining({ description: "model unavailable" }),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("short-circuits embedding rebuild while one is already pending", async () => {
    const { registry, stores, services } = make_vault_mode_harness();
    stores.op.start("vault.rebuild_embeddings", 1);

    await registry.execute(ACTION_IDS.vault_rebuild_embeddings);

    expect(services.vault.rebuild_embeddings).not.toHaveBeenCalled();
    expect(toast.info).toHaveBeenCalledWith(
      "Embedding rebuild already in progress",
    );
  });

  it("short-circuits embedding update while an embed pass is active", async () => {
    const { registry, stores } = make_vault_mode_harness();
    stores.search.set_embedding_progress({
      status: "block_started",
      vault_id: "vault-a",
      total: 2,
    });

    await registry.execute(ACTION_IDS.vault_update_embeddings);

    expect(toast.info).toHaveBeenCalledWith(
      "Embedding update already in progress",
    );
  });
});
