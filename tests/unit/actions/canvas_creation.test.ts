import { expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { register_canvas_actions } from "$lib/features/canvas/application/canvas_actions";
import { TabStore } from "$lib/features/tab";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";

it.each([
  ["board", "Projects", undefined, "Projects/Plan.canvas"],
  ["board", "", undefined, "Plan.canvas"],
  ["board", "selected", "clicked", "clicked/Plan.canvas"],
  ["drawing", "Projects", undefined, "assets/excalidraw/Plan.excalidraw"],
] as const)(
  "creates a %s at the displayed destination: %s / %s",
  async (kind, selected, clicked, path) => {
    const registry = new ActionRegistry();
    const ui = new UIStore();
    ui.selected_folder_path = selected;
    ui.editor_settings.attachment_folder = "assets";
    const tab = new TabStore();
    const service = {
      create_canvas: vi.fn(),
      create_drawing: vi.fn(),
      open_canvas: vi.fn(),
    };
    register_canvas_actions({
      registry,
      stores: { ui, tab, vault: { vault: { id: "vault" } } } as never,
      canvas_service: service as never,
      services: { note: { keep_unsaved_open_note: vi.fn() } } as never,
      document_store: {} as never,
      mcp_service: {} as never,
      mcp_store: {} as never,
      default_mount_config: {
        reset_app_state: false,
        bootstrap_default_vault_path: null,
      },
    });
    await registry.execute(
      kind === "board"
        ? ACTION_IDS.canvas_create_board
        : ACTION_IDS.canvas_create,
      clicked,
    );
    const { folder_path, file_type } = ui.create_canvas_dialog;
    expect([folder_path, "Plan." + file_type].filter(Boolean).join("/")).toBe(
      path,
    );
    await registry.execute(ACTION_IDS.canvas_update_create_name, "Plan");
    await registry.execute(ACTION_IDS.canvas_confirm_create);
    expect(
      kind === "board" ? service.create_canvas : service.create_drawing,
    ).toHaveBeenCalledWith("vault", path);
    expect(service.open_canvas).toHaveBeenCalledWith(
      tab.active_tab_id,
      path,
      file_type,
    );
    expect(ui.create_canvas_dialog.open).toBe(false);
  },
);
