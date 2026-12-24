import { describe, expect, it, vi } from "vitest";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS, type ActionId } from "$lib/app/action_registry/action_ids";
import { register_ui_actions } from "$lib/app/orchestration/ui_actions";
import { SIDEBAR_VIEWS } from "$lib/app/sidebar_views";
import type { WorkbenchLocation } from "$lib/app/workbench/workbench_location";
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
import type { EditorSettings } from "$lib/shared/types/editor_settings";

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
    assistant_proposals: new AssistantProposalStore(),
  };
}

type Stores = ReturnType<typeof create_ui_stores>;

function register(
  stores: Stores,
  options: {
    registry?: ActionRegistry;
    saved?: EditorSettings[];
    refresh_dashboard_stats?: () => Promise<{ status: "skipped" }>;
  } = {},
) {
  const registry = options.registry ?? new ActionRegistry();
  register_ui_actions({
    registry,
    stores,
    services: {
      reference: {},
      vault: {
        refresh_dashboard_stats:
          options.refresh_dashboard_stats ??
          (async () => await Promise.resolve({ status: "skipped" as const })),
      },
      settings: {
        save_settings: async (settings: EditorSettings) => {
          options.saved?.push(settings);
          return await Promise.resolve({ status: "success" as const });
        },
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

function register_spy(registry: ActionRegistry, id: ActionId) {
  const spy = vi.fn();
  registry.register({ id, label: id, execute: spy });
  return spy;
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

  it("shows a primary view and refreshes the dashboard", async () => {
    let refresh_called = 0;
    const stores = create_ui_stores();
    const registry = register(stores, {
      refresh_dashboard_stats: async () => {
        refresh_called += 1;
        return await Promise.resolve({ status: "skipped" as const });
      },
    });

    expect(stores.ui.active_view("primary")).toBe("explorer");
    await registry.execute(ACTION_IDS.ui_set_sidebar_view, "dashboard");
    expect(stores.ui.active_view("primary")).toBe("dashboard");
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

  it("toggles the secondary side bar without touching the graph", async () => {
    const stores = create_ui_stores();
    const registry = new ActionRegistry();
    const close_graph = register_spy(registry, ACTION_IDS.graph_close);
    register(stores, { registry });
    stores.graph.set_panel_open(true);

    await registry.execute(ACTION_IDS.ui_toggle_context_rail);
    expect(stores.ui.is_location_open("secondary")).toBe(false);
    await registry.execute(ACTION_IDS.ui_toggle_context_rail);
    expect(stores.ui.is_location_open("secondary")).toBe(true);
    expect(close_graph).not.toHaveBeenCalled();
    expect(stores.graph.panel_open).toBe(true);
  });

  it("toggles the primary side bar", async () => {
    const stores = create_ui_stores();
    const registry = register(stores);

    await registry.execute(ACTION_IDS.ui_toggle_sidebar);
    expect(stores.ui.is_location_open("primary")).toBe(false);
    await registry.execute(ACTION_IDS.ui_toggle_sidebar);
    expect(stores.ui.is_location_open("primary")).toBe(true);
  });

  it.each<[string, WorkbenchLocation]>([
    ["default location", "secondary"],
    ["moved location", "panel"],
  ])("toggles the outline view in its %s", async (_, location) => {
    const stores = create_ui_stores();
    stores.ui.set_editor_settings({
      ...stores.ui.editor_settings,
      view_locations: location === "secondary" ? {} : { outline: location },
    });
    stores.ui.set_location_open("secondary", false);
    const registry = register(stores);

    await registry.execute(ACTION_IDS.ui_toggle_outline_panel);
    expect(stores.ui.is_location_open(location)).toBe(true);
    expect(stores.ui.active_view(location)).toBe("outline");

    await registry.execute(ACTION_IDS.ui_toggle_outline_panel);
    expect(stores.ui.is_location_open(location)).toBe(false);
  });

  it("toggles panel views from the status bar", async () => {
    const stores = create_ui_stores();
    const registry = register(stores);

    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, "problems");
    expect(stores.ui.is_view_visible("problems")).toBe(true);

    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, "query");
    expect(stores.ui.active_view("panel")).toBe("query");

    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, "query");
    expect(stores.ui.is_location_open("panel")).toBe(false);
  });

  it("delegates terminal tab toggles to the terminal action", async () => {
    const stores = create_ui_stores();
    const registry = new ActionRegistry();
    const terminal_toggle = register_spy(registry, ACTION_IDS.terminal_toggle);
    register(stores, { registry });

    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, "terminal");
    expect(terminal_toggle).toHaveBeenCalledTimes(1);
    expect(stores.ui.is_location_open("panel")).toBe(false);
  });

  it("ignores invalid panel tab arguments", async () => {
    const stores = create_ui_stores();
    const registry = register(stores);

    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, undefined);
    await registry.execute(ACTION_IDS.ui_toggle_bottom_panel_tab, "");
    expect(stores.ui.is_location_open("panel")).toBe(false);
    expect(stores.ui.active_view("panel")).toBe("terminal");
  });

  describe("view open hooks", () => {
    it.each<[string, ActionId]>([
      ["assistant", ACTION_IDS.assistant_open_panel],
      ["terminal", ACTION_IDS.terminal_open],
    ])("showing %s runs its own open action", async (view_id, hook) => {
      const stores = create_ui_stores();
      const registry = new ActionRegistry();
      const spy = register_spy(registry, hook);
      register(stores, { registry });

      await registry.execute(ACTION_IDS.ui_set_sidebar_view, view_id);
      expect(spy).toHaveBeenCalledTimes(1);
    });

    it("showing daily notes only shows the view", async () => {
      const stores = create_ui_stores();
      const registry = new ActionRegistry();
      const open_today = register_spy(
        registry,
        ACTION_IDS.daily_notes_open_today,
      );
      register(stores, { registry });

      await registry.execute(ACTION_IDS.ui_set_sidebar_view, "daily_notes");
      expect(open_today).not.toHaveBeenCalled();
      expect(stores.ui.is_view_visible("daily_notes")).toBe(true);
    });

    it("opening a location runs its active view's open action", async () => {
      const stores = create_ui_stores();
      const registry = new ActionRegistry();
      const open_panel = register_spy(
        registry,
        ACTION_IDS.assistant_open_panel,
      );
      register(stores, { registry });
      stores.ui.set_active_view("secondary", "assistant");
      stores.ui.set_location_open("secondary", false);

      await registry.execute(ACTION_IDS.ui_toggle_context_rail);
      expect(open_panel).toHaveBeenCalledTimes(1);
    });

    it("never runs an open action for the default active view at startup", () => {
      const stores = create_ui_stores();
      const registry = new ActionRegistry();
      const open_panel = register_spy(
        registry,
        ACTION_IDS.assistant_open_panel,
      );
      register(stores, { registry });

      expect(stores.ui.active_view("secondary")).toBe("outline");
      expect(open_panel).not.toHaveBeenCalled();
    });

    it("closing a location whose active view is the terminal runs terminal_close", async () => {
      const stores = create_ui_stores();
      const registry = new ActionRegistry();
      const terminal_close = register_spy(registry, ACTION_IDS.terminal_close);
      register(stores, { registry });
      stores.ui.show_view("terminal");

      await registry.execute(ACTION_IDS.ui_close_location, "panel");
      expect(terminal_close).toHaveBeenCalledTimes(1);
    });

    it("closing a location without a close hook just closes it", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);
      stores.ui.show_view("problems");

      await registry.execute(ACTION_IDS.ui_close_location, "panel");
      expect(stores.ui.is_location_open("panel")).toBe(false);
    });
  });

  describe("moving views", () => {
    it("moves a view, opens its new location and persists the choice", async () => {
      const stores = create_ui_stores();
      const saved: EditorSettings[] = [];
      const registry = register(stores, { saved });
      stores.ui.set_location_open("secondary", false);

      await registry.execute(ACTION_IDS.ui_move_view, {
        view_id: "links",
        location: "panel",
      });

      expect(stores.ui.view_location("links")).toBe("panel");
      expect(stores.ui.is_view_visible("links")).toBe(true);
      expect(stores.ui.is_location_open("secondary")).toBe(false);
      expect(saved.at(-1)?.view_locations).toEqual({ links: "panel" });
    });

    it("survives a simulated restart", async () => {
      const saved: EditorSettings[] = [];
      const registry = register(create_ui_stores(), { saved });
      await registry.execute(ACTION_IDS.ui_move_view, {
        view_id: "explorer",
        location: "secondary",
      });

      const restarted = create_ui_stores();
      const last = saved.at(-1);
      if (!last) throw new Error("move_view saved no settings");
      restarted.ui.set_editor_settings(last);

      expect(restarted.ui.view_location("explorer")).toBe("secondary");
      expect(restarted.ui.view_location("assistant")).toBe("secondary");
    });

    it("runs the moved view's open hook in its new location", async () => {
      const stores = create_ui_stores();
      const registry = new ActionRegistry();
      const terminal_open = register_spy(registry, ACTION_IDS.terminal_open);
      register(stores, { registry });

      await registry.execute(ACTION_IDS.ui_move_view, {
        view_id: "terminal",
        location: "secondary",
      });

      expect(stores.ui.view_location("terminal")).toBe("secondary");
      expect(terminal_open).toHaveBeenCalledTimes(1);
    });

    it("stores nothing for a view moved back to its default location", async () => {
      const stores = create_ui_stores();
      const saved: EditorSettings[] = [];
      const registry = register(stores, { saved });

      await registry.execute(ACTION_IDS.ui_move_view, {
        view_id: "outline",
        location: "primary",
      });
      await registry.execute(ACTION_IDS.ui_move_view, {
        view_id: "outline",
        location: "secondary",
      });

      expect(saved.at(-1)?.view_locations).toEqual({});
    });

    it("un-hides a hidden view moved into the primary side bar", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);
      stores.ui.set_editor_settings({
        ...stores.ui.editor_settings,
        view_locations: { dashboard: "panel" },
      });

      await registry.execute(ACTION_IDS.ui_move_view, {
        view_id: "dashboard",
        location: "primary",
      });

      expect(
        stores.ui.editor_settings.sidebar_views_config.find(
          (entry) => entry.id === "dashboard",
        )?.visible,
      ).toBe(true);
    });

    it("does not show the view when saving the move fails", async () => {
      const stores = create_ui_stores();
      const registry = new ActionRegistry();
      register_ui_actions({
        registry,
        stores,
        services: {
          vault: {
            refresh_dashboard_stats: () =>
              Promise.resolve({ status: "skipped" }),
          },
          settings: {
            save_settings: () =>
              Promise.resolve({ status: "error", error: "disk" }),
          },
        } as never,
        default_mount_config: {
          reset_app_state: true,
          bootstrap_default_vault_path: null,
        },
      });

      await registry.execute(ACTION_IDS.ui_move_view, {
        view_id: "links",
        location: "panel",
      });

      expect(stores.ui.view_location("links")).toBe("secondary");
      expect(stores.ui.is_location_open("panel")).toBe(false);
    });

    it("ignores a move to the current location or an invalid payload", async () => {
      const stores = create_ui_stores();
      const saved: EditorSettings[] = [];
      const registry = register(stores, { saved });

      await registry.execute(ACTION_IDS.ui_move_view, {
        view_id: "terminal",
        location: "panel",
      });
      await registry.execute(ACTION_IDS.ui_move_view, {
        view_id: "terminal",
        location: "left",
      });
      await registry.execute(ACTION_IDS.ui_move_view, "terminal");

      expect(saved).toEqual([]);
    });

    it("reset restores every default location", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);
      await registry.execute(ACTION_IDS.ui_move_view, {
        view_id: "links",
        location: "primary",
      });

      await registry.execute(ACTION_IDS.ui_reset_view_locations);

      expect(stores.ui.editor_settings.view_locations).toEqual({});
      expect(stores.ui.view_location("links")).toBe("secondary");
    });
  });

  describe("status bar hidden items", () => {
    it("persists the hidden ids and ignores non-strings", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);

      await registry.execute(ACTION_IDS.ui_set_status_bar_hidden_items, [
        "zoom",
        7,
      ]);

      expect(stores.ui.editor_settings.status_bar_hidden_items).toEqual([
        "zoom",
      ]);
    });
  });

  describe("tasks panel", () => {
    it("opens the tasks view and leaves the secondary side bar untouched", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);
      stores.ui.show_view("links");

      await registry.execute(ACTION_IDS.ui_toggle_tasks_panel);

      expect(stores.ui.is_view_visible(SIDEBAR_VIEWS.tasks)).toBe(true);
      expect(stores.ui.is_view_visible("links")).toBe(true);
    });

    it("closes the primary side bar when the tasks view is already showing", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);

      await registry.execute(ACTION_IDS.ui_toggle_tasks_panel);
      await registry.execute(ACTION_IDS.ui_toggle_tasks_panel);

      expect(stores.ui.is_location_open("primary")).toBe(false);
      expect(stores.ui.active_view("primary")).toBe(SIDEBAR_VIEWS.tasks);
    });

    it("routes the task view-mode actions to the tasks view", async () => {
      const stores = create_ui_stores();
      const registry = register(stores);

      await registry.execute(ACTION_IDS.ui_show_tasks_kanban);

      expect(stores.task.viewMode).toBe("kanban");
      expect(stores.ui.is_view_visible(SIDEBAR_VIEWS.tasks)).toBe(true);
    });
  });
});
