import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_omnibar_actions } from "$lib/features/search/application/omnibar_actions";
import {
  COMMANDS_REGISTRY,
  sidebar_view_command_id,
} from "$lib/features/search/domain/search_commands";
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
import {
  as_note_path,
  as_vault_id,
  as_vault_path,
} from "$lib/shared/types/ids";
import type { OmnibarItem } from "$lib/shared/types/search";
import { create_test_note, create_test_vault } from "../helpers/test_fixtures";

function create_omnibar_actions_harness() {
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
    bases: new BasesStore(),
    task: new TaskStore(),
    graph: new GraphStore(),
    outline: new OutlineStore(),
    parsed_note_cache: new ParsedNoteCache(),
    reference: new ReferenceStore(),
    assistant_proposals: new AssistantProposalStore(),
  };
  const execute_vault_select = vi.fn((vault_id: unknown) => {
    stores.vault.set_vault(
      create_test_vault({ id: vault_id as ReturnType<typeof as_vault_id> }),
    );
    return Promise.resolve();
  });
  const execute_note_open = vi.fn().mockResolvedValue(undefined);

  const services = {
    reference: {},
    vault: {
      choose_vault_path: vi.fn(),
      change_vault_by_path: vi.fn(),
      change_vault_by_id: vi.fn().mockResolvedValue({
        status: "opened",
        editor_settings: stores.ui.editor_settings,
      }),
      select_pinned_vault_by_slot: vi.fn(),
      remove_vault_from_registry: vi.fn(),
      toggle_vault_pin: vi.fn(),
      rebuild_index: vi.fn(),
      reset_change_operation: vi.fn(),
    },
    note: {
      open_note: vi.fn(),
    },
    folder: {},
    settings: {},
    search: {
      search_commands: vi.fn(() => []),
      search_omnibar: vi.fn().mockResolvedValue({ domain: "notes", items: [] }),
      search_notes_all_vaults: vi.fn().mockResolvedValue({
        status: "success",
        groups: [],
      }),
      reset_search_notes_operation: vi.fn(),
    },
    editor: {},
    clipboard: {},
    shell: {},
    tab: {
      load_tabs: vi.fn().mockResolvedValue(null),
      restore_tabs: vi.fn().mockResolvedValue(undefined),
      save_tabs: vi.fn().mockResolvedValue(undefined),
    },
  };

  register_omnibar_actions({
    registry,
    stores,
    services: services as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
  });

  registry.register({
    id: ACTION_IDS.vault_select,
    label: "Select Vault",
    execute: execute_vault_select,
  });

  registry.register({
    id: ACTION_IDS.note_open,
    label: "Open Note",
    execute: execute_note_open,
  });

  return {
    registry,
    stores,
    services,
    execute_vault_select,
    execute_note_open,
  };
}

describe("register_omnibar_actions", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("opens note after selecting cross-vault hit", async () => {
    const { registry, stores, execute_vault_select, execute_note_open } =
      create_omnibar_actions_harness();
    stores.vault.set_vault(create_test_vault({ id: as_vault_id("vault-a") }));
    const note = create_test_note("docs/alpha", "Alpha");

    await registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "cross_vault_note",
      note,
      vault_id: as_vault_id("vault-b"),
      vault_name: "Vault B",
      score: 1,
      snippet: "alpha",
    });

    expect(execute_vault_select).not.toHaveBeenCalled();
    expect(execute_note_open).not.toHaveBeenCalled();
    expect(stores.ui.cross_vault_open_confirm).toEqual({
      open: true,
      target_vault_id: as_vault_id("vault-b"),
      target_vault_name: "Vault B",
      note_path: note.id,
    });

    await registry.execute(ACTION_IDS.omnibar_confirm_cross_vault_open);

    expect(execute_vault_select).toHaveBeenCalledWith(as_vault_id("vault-b"));
    expect(execute_note_open).toHaveBeenCalledWith({
      note_path: note.id,
      cleanup_if_missing: true,
    });
    expect(stores.ui.cross_vault_open_confirm.open).toBe(false);
  });

  it.each([0, 41, undefined])(
    "opens a search hit at the line of its match: %s",
    async (line) => {
      const note = create_test_note("docs/alpha", "Alpha");
      const place = line === undefined ? {} : { line };
      const { registry, stores, execute_note_open } =
        create_omnibar_actions_harness();
      stores.vault.set_vault(create_test_vault({ id: as_vault_id("vault-a") }));
      const cross_vault = {
        kind: "cross_vault_note",
        note,
        vault_name: "Vault",
        score: 1,
        ...place,
      };

      await registry.execute(ACTION_IDS.omnibar_confirm_item, {
        kind: "note",
        note,
        score: 1,
        ...place,
      });
      await registry.execute(ACTION_IDS.omnibar_confirm_item, {
        ...cross_vault,
        vault_id: as_vault_id("vault-a"),
      });
      await registry.execute(ACTION_IDS.omnibar_confirm_item, {
        ...cross_vault,
        vault_id: as_vault_id("vault-b"),
      });
      await registry.execute(ACTION_IDS.omnibar_confirm_cross_vault_open);

      expect(execute_note_open.mock.calls).toStrictEqual(
        Array(3).fill([
          { note_path: note.id, cleanup_if_missing: true, ...place },
        ]),
      );
    },
  );

  it("keeps the line of an all-vaults hit in its item", async () => {
    const { registry, stores, services } = create_omnibar_actions_harness();
    services.search.search_notes_all_vaults = vi.fn().mockResolvedValue({
      status: "success",
      groups: [
        {
          vault_id: as_vault_id("vault-b"),
          vault_name: "Vault B",
          results: [{ note: create_test_note("ml", "ML"), score: 1, line: 7 }],
        },
      ],
    });
    stores.ui.omnibar = {
      ...stores.ui.omnibar,
      open: true,
      scope: "all_vaults",
    };

    await registry.execute(ACTION_IDS.omnibar_set_query, "machine");
    await vi.advanceTimersByTimeAsync(200);

    expect(stores.search.omnibar_items).toMatchObject([
      { kind: "cross_vault_note", line: 7 },
    ]);
  });

  it("scopes omnibar to selected folder when tree is focused", async () => {
    const { registry, stores } = create_omnibar_actions_harness();
    stores.vault.set_vault(create_test_vault({ id: as_vault_id("vault-a") }));
    stores.ui.set_selected_folder_path("Work/Q2");

    const target = {
      closest: (sel: string) =>
        sel === '[data-vim-nav-region="file_tree"]' ? target : null,
    };
    (globalThis as { document?: unknown }).document = {
      activeElement: target,
    };

    try {
      await registry.execute(ACTION_IDS.omnibar_open);
      expect(stores.ui.omnibar.open).toBe(true);
      expect(stores.ui.omnibar.query).toBe("");
      expect(stores.search.folder_scope).toBe("Work/Q2");
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });

  it("does not pre-fill omnibar when focus is outside the file tree", async () => {
    const { registry, stores } = create_omnibar_actions_harness();
    stores.vault.set_vault(create_test_vault({ id: as_vault_id("vault-a") }));
    stores.ui.set_selected_folder_path("Work/Q2");

    (globalThis as { document?: unknown }).document = {
      activeElement: { closest: () => null },
    };

    try {
      await registry.execute(ACTION_IDS.omnibar_open);
      expect(stores.ui.omnibar.open).toBe(true);
      expect(stores.ui.omnibar.query).toBe("");
    } finally {
      delete (globalThis as { document?: unknown }).document;
    }
  });

  it("sets a folder scope and re-runs the current query with it", async () => {
    const { registry, stores, services } = create_omnibar_actions_harness();
    stores.ui.omnibar = {
      ...stores.ui.omnibar,
      open: true,
      query: "photosynthesis",
      scope: "current_vault",
    };

    await registry.execute(ACTION_IDS.omnibar_set_folder_scope, "Projects");

    expect(stores.search.folder_scope).toBe("Projects");
    expect(services.search.search_omnibar).toHaveBeenCalledWith(
      "photosynthesis",
      expect.any(Boolean),
      expect.any(Boolean),
      "Projects",
    );
  });

  it("clears the folder scope and restores unfiltered search", async () => {
    const { registry, stores, services } = create_omnibar_actions_harness();
    stores.search.set_folder_scope("Projects");
    stores.ui.omnibar = {
      ...stores.ui.omnibar,
      open: true,
      query: "photosynthesis",
      scope: "current_vault",
    };

    await registry.execute(ACTION_IDS.omnibar_set_folder_scope, null);

    expect(stores.search.folder_scope).toBeNull();
    expect(services.search.search_omnibar).toHaveBeenCalledWith(
      "photosynthesis",
      expect.any(Boolean),
      expect.any(Boolean),
      null,
    );
  });

  it("passes the linked-source setting to omnibar search", async () => {
    const { registry, stores, services } = create_omnibar_actions_harness();
    stores.ui.set_editor_settings({
      ...stores.ui.editor_settings,
      reference_include_sources_in_search: false,
    });

    stores.ui.omnibar = { ...stores.ui.omnibar, open: true, query: "" };

    await registry.execute(ACTION_IDS.omnibar_set_query, "photosynthesis");
    await vi.advanceTimersByTimeAsync(200);
    expect(services.search.search_omnibar).toHaveBeenCalledWith(
      "photosynthesis",
      expect.any(Boolean),
      false,
      null,
    );
  });

  it("passes the linked-source setting to cross-vault search", async () => {
    const { registry, stores, services } = create_omnibar_actions_harness();
    stores.ui.set_editor_settings({
      ...stores.ui.editor_settings,
      reference_include_sources_in_search: false,
    });

    stores.ui.omnibar = {
      ...stores.ui.omnibar,
      open: true,
      query: "photosynthesis",
      scope: "current_vault",
    };

    await registry.execute(ACTION_IDS.omnibar_set_scope, "all_vaults");

    expect(services.search.search_notes_all_vaults).toHaveBeenCalledWith(
      "photosynthesis",
      false,
    );
  });

  it("switches scope and searches across all vaults", async () => {
    const { registry, stores, services } = create_omnibar_actions_harness();

    stores.ui.omnibar = {
      ...stores.ui.omnibar,
      open: true,
      query: "machine learning",
      scope: "current_vault",
    };

    await registry.execute(ACTION_IDS.omnibar_set_scope, "all_vaults");

    expect(stores.ui.omnibar.scope).toBe("all_vaults");
    expect(services.search.search_notes_all_vaults).toHaveBeenCalledWith(
      "machine learning",
      true,
    );
  });

  it("maps grouped all-vault results into omnibar cross-vault items", async () => {
    const { registry, stores, services } = create_omnibar_actions_harness();

    services.search.search_notes_all_vaults = vi.fn().mockResolvedValue({
      status: "success",
      groups: [
        {
          vault_id: as_vault_id("vault-b"),
          vault_name: "Vault B",
          vault_path: "/vault/b",
          results: [
            {
              note: {
                id: as_note_path("ml.md"),
                path: as_note_path("ml.md"),
                name: "ml",
                title: "ML",
                mtime_ms: 0,
                ctime_ms: 0,
                size_bytes: 0,
                file_type: null,
              },
              score: 0.9,
              snippet: "machine learning",
            },
          ],
        },
      ],
    });

    stores.ui.omnibar = {
      ...stores.ui.omnibar,
      open: true,
      query: "machine learning",
      scope: "all_vaults",
    };

    await registry.execute(ACTION_IDS.omnibar_set_query, "machine learning");
    await vi.advanceTimersByTimeAsync(200);

    expect(stores.search.omnibar_items).toHaveLength(1);
    expect(stores.search.omnibar_items[0]).toMatchObject({
      kind: "cross_vault_note",
      vault_name: "Vault B",
    });
  });

  it("uses local omnibar search for #planned even in all_vaults scope", async () => {
    const { registry, stores, services } = create_omnibar_actions_harness();
    services.search.search_omnibar = vi.fn().mockResolvedValue({
      domain: "planned",
      items: [
        {
          kind: "planned_note",
          target_path: "docs/planned/a.md",
          ref_count: 4,
          score: 4,
        },
      ],
    });

    stores.ui.omnibar = {
      ...stores.ui.omnibar,
      open: true,
      query: "#planned docs",
      scope: "all_vaults",
    };

    await registry.execute(ACTION_IDS.omnibar_set_query, "#planned docs");
    await vi.advanceTimersByTimeAsync(200);

    expect(services.search.search_notes_all_vaults).not.toHaveBeenCalled();
    expect(services.search.search_omnibar).toHaveBeenCalledWith(
      "#planned docs",
      false,
      true,
      null,
    );
    expect(stores.search.omnibar_items).toEqual([
      {
        kind: "planned_note",
        target_path: "docs/planned/a.md",
        ref_count: 4,
        score: 4,
      },
    ]);
  });

  it("opens planned-note omnibar hit via wiki-link action", async () => {
    const { registry, stores } = create_omnibar_actions_harness();
    const open_wiki_link = vi.fn().mockResolvedValue(undefined);
    registry.register({
      id: ACTION_IDS.note_open_wiki_link,
      label: "Open Wiki Link",
      execute: open_wiki_link,
    });

    stores.ui.omnibar = { ...stores.ui.omnibar, open: true };

    await registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "planned_note",
      target_path: "docs/planned/a.md",
      ref_count: 3,
      score: 3,
    });

    expect(open_wiki_link).toHaveBeenCalledWith({
      raw_path: "docs/planned/a.md",
      base_note_path: "",
      source: "markdown",
    });
    expect(stores.ui.omnibar.open).toBe(false);
  });

  it("cancels cross-vault open confirmation", async () => {
    const { registry, stores } = create_omnibar_actions_harness();
    stores.ui.cross_vault_open_confirm = {
      open: true,
      target_vault_id: as_vault_id("vault-b"),
      target_vault_name: "Vault B",
      note_path: as_note_path("docs/alpha.md"),
    };

    await registry.execute(ACTION_IDS.omnibar_cancel_cross_vault_open);

    expect(stores.ui.cross_vault_open_confirm).toEqual({
      open: false,
      target_vault_id: null,
      target_vault_name: "",
      note_path: null,
    });
  });

  it("omnibar_open opens in current_vault scope", async () => {
    const { registry, stores } = create_omnibar_actions_harness();

    await registry.execute(ACTION_IDS.omnibar_open);

    expect(stores.ui.omnibar.open).toBe(true);
    expect(stores.ui.omnibar.scope).toBe("current_vault");
    expect(stores.ui.omnibar.query).toBe("");
  });

  it("omnibar_open_all_vaults opens in all_vaults scope", async () => {
    const { registry, stores } = create_omnibar_actions_harness();

    await registry.execute(ACTION_IDS.omnibar_open_all_vaults);

    expect(stores.ui.omnibar.open).toBe(true);
    expect(stores.ui.omnibar.scope).toBe("all_vaults");
    expect(stores.ui.omnibar.query).toBe("");
  });

  it("omnibar_open and omnibar_open_all_vaults are independent actions", async () => {
    const { registry, stores } = create_omnibar_actions_harness();

    await registry.execute(ACTION_IDS.omnibar_open);
    expect(stores.ui.omnibar.scope).toBe("current_vault");

    stores.ui.omnibar = { ...stores.ui.omnibar, open: false };

    await registry.execute(ACTION_IDS.omnibar_open_all_vaults);
    expect(stores.ui.omnibar.scope).toBe("all_vaults");

    stores.ui.omnibar = { ...stores.ui.omnibar, open: false };

    await registry.execute(ACTION_IDS.omnibar_open);
    expect(stores.ui.omnibar.scope).toBe("current_vault");
  });

  it("does not prompt switch for vault already marked unavailable", async () => {
    const { registry, stores, execute_vault_select, execute_note_open } =
      create_omnibar_actions_harness();
    const target_vault_id = as_vault_id("vault-b");
    stores.vault.set_recent_vaults([
      {
        id: target_vault_id,
        name: "Vault B",
        path: as_vault_path("/vault/b"),
        created_at: 1,
        is_available: false,
        mode: "vault",
      },
    ]);

    await registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "cross_vault_note",
      note: create_test_note("docs/alpha", "Alpha"),
      vault_id: target_vault_id,
      vault_name: "Vault B",
      vault_is_available: false,
      score: 1,
      snippet: "alpha",
    });

    expect(stores.ui.cross_vault_open_confirm.open).toBe(false);
    expect(execute_vault_select).not.toHaveBeenCalled();
    expect(execute_note_open).not.toHaveBeenCalled();
  });

  it("maps git command palette entries to the matching action ids", async () => {
    const { registry, stores } = create_omnibar_actions_harness();
    const action_spies = {
      [ACTION_IDS.git_push]: vi.fn().mockResolvedValue(undefined),
      [ACTION_IDS.git_pull]: vi.fn().mockResolvedValue(undefined),
      [ACTION_IDS.git_fetch]: vi.fn().mockResolvedValue(undefined),
      [ACTION_IDS.git_add_remote]: vi.fn().mockResolvedValue(undefined),
      [ACTION_IDS.metadata_toggle_panel]: vi.fn().mockResolvedValue(undefined),
    };

    for (const [action_id, execute] of Object.entries(action_spies)) {
      registry.register({
        id: action_id,
        label: action_id,
        execute,
      });
    }

    stores.ui.omnibar = { ...stores.ui.omnibar, open: true };

    const cases = [
      ["git_push", ACTION_IDS.git_push],
      ["git_pull", ACTION_IDS.git_pull],
      ["git_fetch", ACTION_IDS.git_fetch],
      ["git_add_remote", ACTION_IDS.git_add_remote],
      ["toggle_metadata_panel", ACTION_IDS.metadata_toggle_panel],
    ] as const;

    for (const [command_id, action_id] of cases) {
      const command = COMMANDS_REGISTRY.find((item) => item.id === command_id);
      if (!command) {
        throw new Error(`missing command definition for ${command_id}`);
      }

      await registry.execute(ACTION_IDS.omnibar_confirm_item, {
        kind: "command",
        command,
        score: 1,
      });

      expect(action_spies[action_id]).toHaveBeenCalledTimes(1);
      stores.ui.omnibar = { ...stores.ui.omnibar, open: true };
    }
  });

  it("routes a sidebar-view command to ui_set_sidebar_view and records MRU", async () => {
    const { registry, stores } = create_omnibar_actions_harness();
    const set_sidebar_view = vi.fn().mockResolvedValue(undefined);
    registry.register({
      id: ACTION_IDS.ui_set_sidebar_view,
      label: "Set Sidebar View",
      execute: set_sidebar_view,
    });

    stores.ui.omnibar = { ...stores.ui.omnibar, open: true };
    const command_id = sidebar_view_command_id("graph");
    const command = COMMANDS_REGISTRY.find((item) => item.id === command_id);
    if (!command) throw new Error("missing sidebar view command");

    await registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "command",
      command,
      score: 1,
    });

    expect(set_sidebar_view).toHaveBeenCalledWith("graph");
    expect(stores.ui.recent_command_ids[0]).toBe(command_id);
    expect(stores.ui.omnibar.open).toBe(false);
  });

  it("routes configure_sidebar to settings_open with the sidebar category", async () => {
    const { registry, stores } = create_omnibar_actions_harness();
    const settings_open = vi.fn().mockResolvedValue(undefined);
    registry.register({
      id: ACTION_IDS.settings_open,
      label: "Open Settings",
      execute: settings_open,
    });

    stores.ui.omnibar = { ...stores.ui.omnibar, open: true };
    const command = COMMANDS_REGISTRY.find(
      (item) => item.id === "configure_sidebar",
    );
    if (!command) throw new Error("missing configure_sidebar command");

    await registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "command",
      command,
      score: 1,
    });

    expect(settings_open).toHaveBeenCalledWith("sidebar_views");
  });

  it("opens settings at the chosen setting, not just its category", async () => {
    const { registry, stores } = create_omnibar_actions_harness();
    const settings_open = vi.fn().mockResolvedValue(undefined);
    registry.register({
      id: ACTION_IDS.settings_open,
      label: "Open Settings",
      execute: settings_open,
    });

    stores.ui.omnibar = { ...stores.ui.omnibar, open: true };

    await registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "setting",
      setting: {
        key: "autosave_enabled",
        label: "Autosave",
        description: "",
        category: "General ▸ Saving",
        keywords: [],
      },
      score: 1,
    });

    expect(settings_open).toHaveBeenCalledWith("autosave_enabled");
    expect(stores.ui.omnibar.open).toBe(false);
  });

  it("routes view_changelog to help_open with the CHANGELOG guide", async () => {
    const { registry, stores } = create_omnibar_actions_harness();
    const help_open = vi.fn().mockResolvedValue(undefined);
    registry.register({
      id: ACTION_IDS.help_open,
      label: "Open Help",
      execute: help_open,
    });

    stores.ui.omnibar = { ...stores.ui.omnibar, open: true };
    const command = COMMANDS_REGISTRY.find(
      (item) => item.id === "view_changelog",
    );
    if (!command) throw new Error("missing view_changelog command");

    await registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "command",
      command,
      score: 1,
    });

    expect(help_open).toHaveBeenCalledWith("CHANGELOG");
  });

  it("routes open_sidebar_switcher to ui_open_sidebar_switcher", async () => {
    const { registry, stores } = create_omnibar_actions_harness();
    const open_switcher = vi.fn().mockResolvedValue(undefined);
    registry.register({
      id: ACTION_IDS.ui_open_sidebar_switcher,
      label: "Open Sidebar Switcher",
      execute: open_switcher,
    });

    stores.ui.omnibar = { ...stores.ui.omnibar, open: true };
    const command = COMMANDS_REGISTRY.find(
      (item) => item.id === "open_sidebar_switcher",
    );
    if (!command) throw new Error("missing open_sidebar_switcher command");

    await registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "command",
      command,
      score: 1,
    });

    expect(open_switcher).toHaveBeenCalledTimes(1);
  });

  describe("view controls", () => {
    const raw_items = (): OmnibarItem[] => [
      { kind: "note", note: create_test_note("docs/beta", "Beta"), score: 1 },
      {
        kind: "note",
        note: create_test_note("docs/alpha", "Alpha"),
        score: 0.5,
      },
      {
        kind: "command",
        command: {
          id: "open_settings",
          label: "Open Settings",
          description: "",
          keywords: [],
          icon: "settings",
        },
        score: 0,
      } as OmnibarItem,
      {
        kind: "setting",
        setting: {
          key: "editor.font",
          label: "Font",
          description: "",
          category: "Editor",
          keywords: [],
        },
        score: 0,
      },
    ];

    function seed_results(
      harness: ReturnType<typeof create_omnibar_actions_harness>,
    ): OmnibarItem[] {
      const raw = raw_items();
      harness.stores.search.set_omnibar_items_raw(raw);
      harness.stores.search.set_omnibar_items(raw);
      return raw;
    }

    it("re-derives from raw on kind filter toggle without re-querying", async () => {
      const harness = create_omnibar_actions_harness();
      const raw = seed_results(harness);

      await harness.registry.execute(
        ACTION_IDS.omnibar_toggle_kind_filter,
        "commands",
      );
      expect(harness.stores.search.omnibar_items.map((i) => i.kind)).toEqual([
        "command",
      ]);
      expect(harness.stores.ui.omnibar.selected_index).toBe(0);
      expect(harness.services.search.search_omnibar).not.toHaveBeenCalled();

      await harness.registry.execute(
        ACTION_IDS.omnibar_toggle_kind_filter,
        "commands",
      );
      expect(harness.stores.search.omnibar_items).toEqual(raw);
    });

    it("sorts by name and restores raw order when back on relevance", async () => {
      const harness = create_omnibar_actions_harness();
      const raw = seed_results(harness);

      await harness.registry.execute(ACTION_IDS.omnibar_set_sort_mode, "name");
      expect(
        harness.stores.search.omnibar_items.map((i) => {
          switch (i.kind) {
            case "note":
              return i.note.title;
            case "command":
              return i.command.label;
            case "setting":
              return i.setting.label;
            default:
              return "";
          }
        }),
      ).toEqual(["Alpha", "Beta", "Font", "Open Settings"]);
      expect(harness.services.search.search_omnibar).not.toHaveBeenCalled();

      await harness.registry.execute(
        ACTION_IDS.omnibar_set_sort_mode,
        "relevance",
      );
      expect(harness.stores.search.omnibar_items).toEqual(raw);
    });

    it("clear_filters resets kind filters and sort mode", async () => {
      const harness = create_omnibar_actions_harness();
      const raw = seed_results(harness);
      harness.stores.ui.omnibar = {
        ...harness.stores.ui.omnibar,
        kind_filters: ["settings"],
        sort_mode: "name",
      };

      await harness.registry.execute(ACTION_IDS.omnibar_clear_filters);

      expect(harness.stores.ui.omnibar.kind_filters).toEqual([]);
      expect(harness.stores.ui.omnibar.sort_mode).toBe("relevance");
      expect(harness.stores.search.omnibar_items).toEqual(raw);
    });

    it("filter toggles keep the current scope and query", async () => {
      const harness = create_omnibar_actions_harness();
      seed_results(harness);
      harness.stores.ui.omnibar = {
        ...harness.stores.ui.omnibar,
        open: true,
        query: "machine learning",
        scope: "all_vaults",
      };

      await harness.registry.execute(
        ACTION_IDS.omnibar_toggle_file_type_filter,
        "markdown",
      );
      await harness.registry.execute(
        ACTION_IDS.omnibar_toggle_kind_filter,
        "notes",
      );
      await harness.registry.execute(ACTION_IDS.omnibar_set_sort_mode, "name");

      expect(harness.stores.ui.omnibar.scope).toBe("all_vaults");
      expect(harness.stores.ui.omnibar.query).toBe("machine learning");
      expect(harness.stores.ui.omnibar.open).toBe(true);
    });

    it("scope changes keep active filters and sort mode", async () => {
      const harness = create_omnibar_actions_harness();
      seed_results(harness);
      harness.stores.ui.omnibar = {
        ...harness.stores.ui.omnibar,
        open: true,
        query: "machine learning",
        scope: "current_vault",
        file_type_filters: ["markdown"],
        kind_filters: ["notes"],
        sort_mode: "name",
      };

      await harness.registry.execute(
        ACTION_IDS.omnibar_set_scope,
        "all_vaults",
      );

      expect(harness.stores.ui.omnibar.scope).toBe("all_vaults");
      expect(harness.stores.ui.omnibar.file_type_filters).toEqual(["markdown"]);
      expect(harness.stores.ui.omnibar.kind_filters).toEqual(["notes"]);
      expect(harness.stores.ui.omnibar.sort_mode).toBe("name");
    });

    it("applies pre-set kind filters and sort to fresh query results", async () => {
      const harness = create_omnibar_actions_harness();
      harness.services.search.search_omnibar = vi
        .fn()
        .mockResolvedValue({ domain: "notes", items: raw_items() });
      harness.stores.ui.omnibar = {
        ...harness.stores.ui.omnibar,
        open: true,
        kind_filters: ["notes"],
        sort_mode: "name",
      };

      await harness.registry.execute(ACTION_IDS.omnibar_set_query, "doc");
      await vi.advanceTimersByTimeAsync(200);

      expect(
        harness.stores.search.omnibar_items.map(
          (i) => i.kind === "note" && i.note.title,
        ),
      ).toEqual(["Alpha", "Beta"]);
    });
  });
});

describe("omnibar folders and direction", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it("discovers nested folders after a trailing slash and reveals on confirm", async () => {
    const harness = create_omnibar_actions_harness();
    harness.stores.notes.set_folder_paths(["projects", "projects/nested"]);
    const reveal = vi.fn().mockResolvedValue(undefined);
    harness.registry.register({
      id: ACTION_IDS.filetree_reveal_folder,
      label: "Reveal folder",
      execute: reveal,
    });

    await harness.registry.execute(ACTION_IDS.omnibar_set_query, "projects/");
    await vi.advanceTimersByTimeAsync(200);

    expect(harness.stores.search.omnibar_items).toContainEqual({
      kind: "folder",
      path: "projects",
    });
    expect(harness.stores.search.omnibar_items).toContainEqual({
      kind: "folder",
      path: "projects/nested",
    });

    await harness.registry.execute(ACTION_IDS.omnibar_confirm_item, {
      kind: "folder",
      path: "projects/nested",
    });
    expect(reveal).toHaveBeenCalledWith("projects/nested");
    expect(harness.execute_note_open).not.toHaveBeenCalled();
  });

  it("fuzzy-matches folders for a plain query without a trailing slash", async () => {
    const harness = create_omnibar_actions_harness();
    harness.stores.notes.set_folder_paths([
      "1_INBOX",
      "4_PROJ",
      "4_PROJ/prior",
    ]);
    harness.services.search.search_omnibar = vi.fn().mockResolvedValue({
      domain: "notes",
      items: [
        {
          kind: "note",
          note: create_test_note("prior/todo.md", "Prior Todo"),
          score: 1,
        },
      ],
    });

    await harness.registry.execute(ACTION_IDS.omnibar_set_query, "prior");
    await vi.advanceTimersByTimeAsync(200);

    expect(harness.stores.search.omnibar_items).toContainEqual({
      kind: "note",
      note: expect.objectContaining({ title: "Prior Todo" }),
      score: 1,
    });
    const folder_paths = harness.stores.search.omnibar_items
      .filter((item) => item.kind === "folder")
      .map((item) => (item.kind === "folder" ? item.path : ""));
    expect(folder_paths).toEqual(["4_PROJ/prior"]);
  });

  it("narrows to folders only when the folders tab is active", async () => {
    const harness = create_omnibar_actions_harness();
    harness.stores.notes.set_folder_paths(["4_PROJ/prior"]);
    harness.services.search.search_omnibar = vi.fn().mockResolvedValue({
      domain: "notes",
      items: [
        {
          kind: "note",
          note: create_test_note("prior/todo.md", "Prior Todo"),
          score: 1,
        },
      ],
    });

    await harness.registry.execute(
      ACTION_IDS.omnibar_toggle_kind_filter,
      "folders",
    );
    await harness.registry.execute(ACTION_IDS.omnibar_set_query, "prior");
    await vi.advanceTimersByTimeAsync(200);

    expect(
      harness.stores.search.omnibar_items.map((item) => item.kind),
    ).toEqual(["folder"]);
    expect(harness.stores.search.omnibar_items[0]).toEqual({
      kind: "folder",
      path: "4_PROJ/prior",
    });
  });

  it("excludes folders from the all-vaults scope", async () => {
    const harness = create_omnibar_actions_harness();
    harness.stores.notes.set_folder_paths(["4_PROJ/prior"]);

    await harness.registry.execute(ACTION_IDS.omnibar_set_scope, "all_vaults");
    await harness.registry.execute(ACTION_IDS.omnibar_set_query, "prior");
    await vi.advanceTimersByTimeAsync(200);

    expect(
      harness.stores.search.omnibar_items.filter(
        (item) => item.kind === "folder",
      ),
    ).toEqual([]);
  });

  it("toggles direction outside relevance and ignores relevance", async () => {
    const harness = create_omnibar_actions_harness();
    harness.stores.search.set_omnibar_items_raw([
      { kind: "note", note: create_test_note("b.md", "Beta"), score: 1 },
      { kind: "note", note: create_test_note("a.md", "Alpha"), score: 1 },
    ]);

    await harness.registry.execute(ACTION_IDS.omnibar_toggle_sort_order);
    expect(harness.stores.ui.omnibar.sort_ascending).toBe(true);

    await harness.registry.execute(ACTION_IDS.omnibar_set_sort_mode, "name");
    await harness.registry.execute(ACTION_IDS.omnibar_toggle_sort_order);
    expect(harness.stores.ui.omnibar.sort_ascending).toBe(false);
    expect(
      harness.stores.search.omnibar_items.map(
        (item) => item.kind === "note" && item.note.title,
      ),
    ).toEqual(["Beta", "Alpha"]);
  });
});
