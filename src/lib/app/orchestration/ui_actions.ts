import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import { SIDEBAR_VIEWS } from "$lib/app/sidebar_views";
import type { SidebarView } from "$lib/app/sidebar_views";
import {
  is_workbench_location,
  with_view_location,
  type WorkbenchLocation,
} from "$lib/app/workbench/workbench_location";
import type { ShellResult } from "$lib/features/shell";
import { toast_error } from "$lib/shared/ui/error_toast";
import { view_hooks } from "$lib/app/workbench/view_hooks";
import {
  coerce_status_bar_hidden_items,
  type EditorSettings,
} from "$lib/shared/types/editor_settings";

export function register_ui_actions(input: ActionRegistrationInput) {
  const { registry, stores, services } = input;

  function parse_sidebar_view(input_view: unknown): SidebarView {
    const value = String(input_view).trim();
    if (!value) return SIDEBAR_VIEWS.explorer;
    return value;
  }

  function parse_move(
    payload: unknown,
  ): { view_id: string; location: WorkbenchLocation } | null {
    if (typeof payload !== "object" || payload === null) return null;
    const { view_id, location } = payload as Record<string, unknown>;
    if (typeof view_id !== "string" || !view_id) return null;
    if (!is_workbench_location(location)) return null;
    return { view_id, location };
  }

  async function persist_settings(
    patch: Partial<EditorSettings>,
  ): Promise<boolean> {
    const updated: EditorSettings = { ...stores.ui.editor_settings, ...patch };
    const result = await services.settings.save_settings(updated);
    if (result.status !== "success") return false;
    stores.ui.set_editor_settings(updated);
    return true;
  }

  function shown_in_activity_bar(
    config: EditorSettings["sidebar_views_config"],
    view_id: string,
  ): EditorSettings["sidebar_views_config"] {
    return config.map((entry) =>
      entry.id === view_id ? { ...entry, visible: true } : entry,
    );
  }

  async function close_location(location: WorkbenchLocation) {
    const close = view_hooks(stores.ui.active_view(location)).close;
    if (close) {
      await registry.execute(close);
      return;
    }
    stores.ui.set_location_open(location, false);
  }

  async function open_location(location: WorkbenchLocation) {
    const show = view_hooks(stores.ui.active_view(location)).show;
    if (show) {
      await registry.execute(show);
      return;
    }
    stores.ui.set_location_open(location, true);
  }

  async function toggle_location(location: WorkbenchLocation) {
    if (stores.ui.is_location_open(location)) await close_location(location);
    else await open_location(location);
  }

  function set_vault_dashboard_open(open: boolean) {
    stores.ui.vault_dashboard = { open };
  }

  function set_sidebar_switcher_open(open: boolean) {
    stores.ui.sidebar_switcher = { open };
  }

  function register_shell_action(
    id: string,
    label: string,
    error_title: string,
    call: (target: string) => Promise<ShellResult>,
  ) {
    registry.register({
      id,
      label,
      execute: async (target: unknown) => {
        if (typeof target !== "string") return;
        const result = await call(target);
        if (result.status === "failed") toast_error(error_title, result.error);
      },
    });
  }

  register_shell_action(
    ACTION_IDS.shell_open_url,
    "Open External URL",
    "Couldn't open the link",
    (url) => services.shell.open_url(url),
  );

  register_shell_action(
    ACTION_IDS.shell_open_path,
    "Open File Path",
    "Couldn't open the file",
    (path) => services.shell.open_path(path),
  );

  register_shell_action(
    ACTION_IDS.shell_reveal_in_file_manager,
    "Reveal in File Manager",
    "Couldn't show the item in the file manager",
    (path) => services.shell.reveal_in_file_manager(path),
  );

  registry.register({
    id: ACTION_IDS.ui_toggle_sidebar,
    label: "Toggle Primary Side Bar",
    shortcut: "CmdOrCtrl+B",
    execute: () => toggle_location("primary"),
  });

  registry.register({
    id: ACTION_IDS.ui_toggle_zen_mode,
    label: "Toggle Zen Mode",
    shortcut: "CmdOrCtrl+Shift+Z",
    execute: () => {
      stores.ui.toggle_zen_mode();
    },
  });

  registry.register({
    id: ACTION_IDS.ui_toggle_focus_mode,
    label: "Toggle Focus Mode",
    shortcut: "CmdOrCtrl+Shift+Enter",
    execute: () => {
      stores.ui.toggle_zen_mode();
    },
  });

  registry.register({
    id: ACTION_IDS.ui_select_folder,
    label: "Select Folder",
    execute: (path: unknown) => {
      stores.ui.set_selected_folder_path(String(path));
    },
  });

  registry.register({
    id: ACTION_IDS.ui_set_sidebar_view,
    label: "Show View",
    execute: async (view: unknown) => {
      const next_view = parse_sidebar_view(view);
      const show = view_hooks(next_view).show;
      if (show) await registry.execute(show);
      else stores.ui.show_view(next_view);
      if (next_view === SIDEBAR_VIEWS.dashboard) {
        void services.vault.refresh_dashboard_stats();
      }
    },
  });

  registry.register({
    id: ACTION_IDS.ui_toggle_context_rail,
    label: "Toggle Secondary Side Bar",
    shortcut: "CmdOrCtrl+Shift+L",
    execute: () => toggle_location("secondary"),
  });

  registry.register({
    id: ACTION_IDS.ui_close_location,
    label: "Close Side Bar or Panel",
    execute: (location: unknown) => {
      if (!is_workbench_location(location)) return;
      return close_location(location);
    },
  });

  registry.register({
    id: ACTION_IDS.ui_move_view,
    label: "Move View",
    execute: async (payload: unknown) => {
      const move = parse_move(payload);
      if (!move) return;
      const { view_id, location } = move;
      if (stores.ui.view_location(view_id) === location) return;
      const settings = stores.ui.editor_settings;
      const saved = await persist_settings({
        view_locations: with_view_location(
          settings.view_locations,
          view_id,
          location,
        ),
        sidebar_views_config:
          location === "primary"
            ? shown_in_activity_bar(settings.sidebar_views_config, view_id)
            : settings.sidebar_views_config,
      });
      if (!saved) return;
      await registry.execute(ACTION_IDS.ui_set_sidebar_view, view_id);
    },
  });

  registry.register({
    id: ACTION_IDS.ui_reset_view_locations,
    label: "Reset View Locations",
    execute: async () => {
      await persist_settings({ view_locations: {} });
    },
  });

  registry.register({
    id: ACTION_IDS.ui_set_status_bar_hidden_items,
    label: "Set Hidden Status Bar Items",
    execute: async (payload: unknown) => {
      const status_bar_hidden_items = coerce_status_bar_hidden_items(payload);
      await persist_settings({ status_bar_hidden_items });
    },
  });

  registry.register({
    id: ACTION_IDS.ui_toggle_outline_panel,
    label: "Toggle Outline Panel",
    execute: () => {
      stores.ui.toggle_view("outline");
    },
  });

  registry.register({
    id: ACTION_IDS.ui_toggle_tasks_panel,
    label: "Toggle Tasks Panel",
    shortcut: "CmdOrCtrl+Alt+T",
    execute: () => {
      stores.ui.toggle_view(SIDEBAR_VIEWS.tasks);
    },
  });

  registry.register({
    id: ACTION_IDS.ui_show_tasks_list,
    label: "Show Task List",
    execute: () => {
      stores.task.setViewMode("list");
      stores.ui.show_view(SIDEBAR_VIEWS.tasks);
    },
  });

  registry.register({
    id: ACTION_IDS.ui_show_tasks_kanban,
    label: "Show Task Kanban",
    execute: () => {
      stores.task.setViewMode("kanban");
      stores.ui.show_view(SIDEBAR_VIEWS.tasks);
    },
  });

  registry.register({
    id: ACTION_IDS.ui_show_tasks_schedule,
    label: "Show Task Schedule",
    execute: () => {
      stores.task.setViewMode("schedule");
      stores.ui.show_view(SIDEBAR_VIEWS.tasks);
    },
  });

  registry.register({
    id: ACTION_IDS.ui_quick_capture,
    label: "Quick Capture Task",
    shortcut: "CmdOrCtrl+Shift+K",
    execute: () => {
      stores.ui.quick_capture_open = true;
    },
  });

  registry.register({
    id: ACTION_IDS.query_builder_open,
    label: "Build query…",
    execute: () => {
      stores.ui.query_builder_open = true;
    },
  });

  registry.register({
    id: ACTION_IDS.ui_open_vault_dashboard,
    label: "Open Vault Dashboard",
    shortcut: "CmdOrCtrl+Shift+D",
    execute: () => {
      set_vault_dashboard_open(true);
      void services.vault.refresh_dashboard_stats();
    },
  });

  registry.register({
    id: ACTION_IDS.ui_close_vault_dashboard,
    label: "Close Vault Dashboard",
    execute: () => {
      set_vault_dashboard_open(false);
    },
  });

  registry.register({
    id: ACTION_IDS.ui_open_sidebar_switcher,
    label: "Go to Sidebar View",
    execute: () => {
      set_sidebar_switcher_open(true);
    },
  });

  registry.register({
    id: ACTION_IDS.ui_close_sidebar_switcher,
    label: "Close Sidebar View Switcher",
    execute: () => {
      set_sidebar_switcher_open(false);
    },
  });

  registry.register({
    id: ACTION_IDS.ui_toggle_bottom_panel,
    label: "Toggle Panel",
    execute: () => toggle_location("panel"),
  });

  registry.register({
    id: ACTION_IDS.ui_toggle_bottom_panel_tab,
    label: "Toggle Bottom Panel Tab",
    execute: async (tab: unknown) => {
      if (typeof tab !== "string" || !tab) return;

      if (tab === "terminal") {
        await registry.execute(ACTION_IDS.terminal_toggle);
        return;
      }

      stores.ui.toggle_view(tab);
    },
  });

  registry.register({
    id: ACTION_IDS.outline_scroll_to_heading,
    label: "Scroll to Heading",
    execute: (heading_id: unknown) => {
      if (typeof heading_id !== "string") return;
      const active_tab = stores.tab.active_tab;
      if (active_tab?.kind === "document") {
        services.document.request_html_outline_heading(
          active_tab.id,
          heading_id,
        );
        return;
      }
      const heading = stores.outline.headings.find((h) => h.id === heading_id);
      if (heading) services.editor.scroll_to_heading(heading);
    },
  });

  registry.register({
    id: ACTION_IDS.outline_scroll_to_fragment,
    label: "Scroll to Fragment",
    execute: (fragment: unknown) => {
      if (typeof fragment !== "string" || fragment === "") return;
      services.editor.scroll_to_heading_fragment(fragment);
    },
  });
}
