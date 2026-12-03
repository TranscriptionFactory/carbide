import { describe, expect, it, vi } from "vitest";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_ui_actions } from "$lib/app/orchestration/ui_actions";
import { SIDEBAR_VIEWS } from "$lib/app/sidebar_views";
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

function create_ui_stores() {
  return {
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
  };
}

describe("register_ui_actions", () => {
  it("opens and closes vault dashboard", async () => {
    const registry = new ActionRegistry();
    let refresh_called = 0;
    const stores = create_ui_stores();
    const refresh_dashboard_stats = async () => {
      refresh_called += 1;
      return await Promise.resolve({ status: "skipped" as const });
    };

    register_ui_actions({
      registry,
      stores,
      services: {
        reference: {},
        vault: { refresh_dashboard_stats },
        shell: { open_url: async () => {}, open_path: async () => {} },
      } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });

    expect(stores.ui.vault_dashboard.open).toBe(false);

    await registry.execute(ACTION_IDS.ui_open_vault_dashboard);
    expect(stores.ui.vault_dashboard.open).toBe(true);
    expect(refresh_called).toBe(1);

    await registry.execute(ACTION_IDS.ui_close_vault_dashboard);
    expect(stores.ui.vault_dashboard.open).toBe(false);
  });

  it("accepts dashboard sidebar view", async () => {
    const registry = new ActionRegistry();
    let refresh_called = 0;
    const stores = create_ui_stores();

    register_ui_actions({
      registry,
      stores,
      services: {
        reference: {},
        vault: {
          refresh_dashboard_stats: async () => {
            refresh_called += 1;
            return await Promise.resolve({ status: "skipped" as const });
          },
        },
        shell: { open_url: async () => {}, open_path: async () => {} },
      } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });

    expect(stores.ui.sidebar_view).toBe("explorer");
    await registry.execute(ACTION_IDS.ui_set_sidebar_view, "dashboard");
    expect(stores.ui.sidebar_view).toBe("dashboard");
    expect(refresh_called).toBe(1);
  });

  it("toggles zen mode", async () => {
    const registry = new ActionRegistry();
    const stores = create_ui_stores();

    register_ui_actions({
      registry,
      stores,
      services: {
        reference: {},
        vault: {
          refresh_dashboard_stats: async () =>
            await Promise.resolve({ status: "skipped" as const }),
        },
        shell: { open_url: async () => {}, open_path: async () => {} },
      } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });

    expect(stores.ui.zen_mode).toBe(false);
    await registry.execute(ACTION_IDS.ui_toggle_zen_mode);
    expect(stores.ui.zen_mode).toBe(true);
    await registry.execute(ACTION_IDS.ui_toggle_zen_mode);
    expect(stores.ui.zen_mode).toBe(false);
  });

  it("closes the graph when toggling the context rail", async () => {
    const registry = new ActionRegistry();
    const stores = create_ui_stores();

    stores.graph.set_panel_open(true);
    stores.ui.set_context_rail_tab("metadata");

    const close_graph = vi.fn().mockImplementation(() => {
      stores.graph.clear();
      stores.ui.set_location_open("secondary", false);
    });

    registry.register({
      id: ACTION_IDS.graph_close,
      label: "Close Graph",
      execute: close_graph,
    });

    register_ui_actions({
      registry,
      stores,
      services: {
        reference: {},
        vault: {
          refresh_dashboard_stats: async () =>
            await Promise.resolve({ status: "skipped" as const }),
        },
        shell: { open_url: async () => {}, open_path: async () => {} },
      } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });

    await registry.execute(ACTION_IDS.ui_toggle_context_rail);

    expect(close_graph).toHaveBeenCalledTimes(1);
    expect(stores.graph.panel_open).toBe(false);
    expect(stores.ui.context_rail_open).toBe(false);
  });

  it("toggles context rail outline when outline_mode is rail", async () => {
    const registry = new ActionRegistry();
    const stores = create_ui_stores();
    stores.ui.set_editor_settings({
      ...stores.ui.editor_settings,
      outline_mode: "rail",
    });

    register_ui_actions({
      registry,
      stores,
      services: {
        reference: {},
        vault: {
          refresh_dashboard_stats: async () =>
            await Promise.resolve({ status: "skipped" as const }),
        },
        shell: { open_url: async () => {}, open_path: async () => {} },
      } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });

    await registry.execute(ACTION_IDS.ui_toggle_outline_panel);
    expect(stores.ui.context_rail_open).toBe(true);
    expect(stores.ui.context_rail_tab).toBe("outline");

    await registry.execute(ACTION_IDS.ui_toggle_outline_panel);
    expect(stores.ui.context_rail_open).toBe(false);
  });

  it("toggles the docked outline pane when outline_mode is docked", async () => {
    const registry = new ActionRegistry();
    const stores = create_ui_stores();
    stores.ui.set_editor_settings({
      ...stores.ui.editor_settings,
      outline_mode: "docked",
    });

    register_ui_actions({
      registry,
      stores,
      services: {
        reference: {},
        vault: {
          refresh_dashboard_stats: async () =>
            await Promise.resolve({ status: "skipped" as const }),
        },
        shell: { open_url: async () => {}, open_path: async () => {} },
      } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });

    expect(stores.ui.outline_docked_open).toBe(true);

    await registry.execute(ACTION_IDS.ui_toggle_outline_panel);
    expect(stores.ui.outline_docked_open).toBe(false);
    expect(stores.ui.context_rail_open).toBe(false);

    await registry.execute(ACTION_IDS.ui_toggle_outline_panel);
    expect(stores.ui.outline_docked_open).toBe(true);
  });

  it("toggles bottom panel tabs from the status bar", async () => {
    const registry = new ActionRegistry();
    const stores = create_ui_stores();

    register_ui_actions({
      registry,
      stores,
      services: {
        reference: {},
        vault: {
          refresh_dashboard_stats: async () =>
            await Promise.resolve({ status: "skipped" as const }),
        },
        shell: { open_url: async () => {}, open_path: async () => {} },
      } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });

    expect(stores.ui.bottom_panel_open).toBe(false);

    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, "problems");
    expect(stores.ui.bottom_panel_open).toBe(true);
    expect(stores.ui.bottom_panel_tab).toBe("problems");

    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, "assistant");
    expect(stores.ui.bottom_panel_open).toBe(true);
    expect(stores.ui.bottom_panel_tab).toBe("assistant");

    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, "assistant");
    expect(stores.ui.bottom_panel_open).toBe(false);
    expect(stores.ui.bottom_panel_tab).toBe("assistant");
  });

  it("delegates terminal tab toggles to the terminal action", async () => {
    const registry = new ActionRegistry();
    const stores = create_ui_stores();

    const terminal_toggle = vi.fn();
    registry.register({
      id: ACTION_IDS.terminal_toggle,
      label: "Toggle Terminal",
      execute: terminal_toggle,
    });

    register_ui_actions({
      registry,
      stores,
      services: {
        reference: {},
        vault: {
          refresh_dashboard_stats: async () =>
            await Promise.resolve({ status: "skipped" as const }),
        },
        shell: { open_url: async () => {}, open_path: async () => {} },
      } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });

    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, "terminal");
    expect(terminal_toggle).toHaveBeenCalledTimes(1);
    expect(stores.ui.bottom_panel_open).toBe(false);
  });

  it("ignores unknown bottom panel tabs", async () => {
    const registry = new ActionRegistry();
    const stores = create_ui_stores();

    register_ui_actions({
      registry,
      stores,
      services: {
        reference: {},
        vault: {
          refresh_dashboard_stats: async () =>
            await Promise.resolve({ status: "skipped" as const }),
        },
        shell: { open_url: async () => {}, open_path: async () => {} },
      } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });

    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, "bogus");
    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, undefined);
    expect(stores.ui.bottom_panel_open).toBe(false);
    expect(stores.ui.bottom_panel_tab).toBe("terminal");
  });

  it("switches from graph to outline by closing graph first", async () => {
    const registry = new ActionRegistry();
    const stores = create_ui_stores();
    stores.ui.set_editor_settings({
      ...stores.ui.editor_settings,
      outline_mode: "rail",
    });

    stores.graph.set_panel_open(true);
    stores.ui.set_context_rail_tab("metadata");

    const close_graph = vi.fn();

    registry.register({
      id: ACTION_IDS.graph_close,
      label: "Close Graph",
      execute: close_graph,
    });

    register_ui_actions({
      registry,
      stores,
      services: {
        reference: {},
        vault: {
          refresh_dashboard_stats: async () =>
            await Promise.resolve({ status: "skipped" as const }),
        },
        shell: { open_url: async () => {}, open_path: async () => {} },
      } as never,
      default_mount_config: {
        reset_app_state: true,
        bootstrap_default_vault_path: null,
      },
    });

    await registry.execute(ACTION_IDS.ui_toggle_outline_panel);

    expect(close_graph).toHaveBeenCalledWith({ preserve_context_rail: true });
    expect(stores.ui.context_rail_open).toBe(true);
    expect(stores.ui.context_rail_tab).toBe("outline");
  });

  describe("tasks panel", () => {
    function register(stores: ReturnType<typeof create_ui_stores>) {
      const registry = new ActionRegistry();
      register_ui_actions({
        registry,
        stores,
        services: {
          reference: {},
          vault: {
            refresh_dashboard_stats: async () =>
              await Promise.resolve({ status: "skipped" as const }),
          },
          shell: { open_url: async () => {}, open_path: async () => {} },
        } as never,
        default_mount_config: {
          reset_app_state: true,
          bootstrap_default_vault_path: null,
        },
      });
      return registry;
    }

    it("opens the tasks sidebar view and leaves the context rail untouched", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);
      stores.ui.set_context_rail_tab("links");

      await registry.execute(ACTION_IDS.ui_toggle_tasks_panel);

      expect(stores.ui.sidebar_view).toBe(SIDEBAR_VIEWS.tasks);
      expect(stores.ui.sidebar_open).toBe(true);
      expect(stores.ui.context_rail_open).toBe(true);
      expect(stores.ui.context_rail_tab).toBe("links");
    });

    it("closes the sidebar when the tasks view is already showing", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);

      await registry.execute(ACTION_IDS.ui_toggle_tasks_panel);
      await registry.execute(ACTION_IDS.ui_toggle_tasks_panel);

      expect(stores.ui.sidebar_open).toBe(false);
      expect(stores.ui.sidebar_view).toBe(SIDEBAR_VIEWS.tasks);
    });

    it("reopens the tasks view when another sidebar view is showing", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);
      stores.ui.show_view(SIDEBAR_VIEWS.explorer);

      await registry.execute(ACTION_IDS.ui_toggle_tasks_panel);

      expect(stores.ui.sidebar_view).toBe(SIDEBAR_VIEWS.tasks);
      expect(stores.ui.sidebar_open).toBe(true);
    });

    it("routes the task view-mode actions to the sidebar", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);

      await registry.execute(ACTION_IDS.ui_show_tasks_kanban);

      expect(stores.task.viewMode).toBe("kanban");
      expect(stores.ui.sidebar_view).toBe(SIDEBAR_VIEWS.tasks);
      expect(stores.ui.context_rail_open).toBe(false);
    });
  });
});
