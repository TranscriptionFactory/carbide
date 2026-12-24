import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import type { CanvasService } from "$lib/features/canvas/application/canvas_service";
import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";
import type { DocumentStore } from "$lib/features/document";
import type { McpService, McpStore } from "$lib/features/mcp";
import type { PathMove } from "$lib/shared/utils/path";
import { format_note_name } from "$lib/features/note";

function sanitize_canvas_name(name: string): string {
  return name
    .trim()
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, "_")
    .replace(/\.+$/, "");
}

function build_canvas_path(
  folder: string,
  name: string,
  extension: string,
): string {
  const sanitized = sanitize_canvas_name(name);
  const base = sanitized || `Untitled ${Date.now()}`;
  const prefix = folder ? `${folder}/` : "";
  return `${prefix}${base}.${extension}`;
}

export function register_canvas_actions(
  input: ActionRegistrationInput & {
    canvas_service: CanvasService;
    document_store: DocumentStore;
    mcp_service: McpService;
    mcp_store: McpStore;
  },
) {
  const {
    registry,
    stores,
    canvas_service,
    document_store,
    mcp_service,
    mcp_store,
  } = input;

  const board_connect_open = () => stores.ui.board_connect_dialog.open;

  async function copy_board_credential() {
    try {
      await input.services.clipboard.copy_text(
        stores.ui.board_connect_dialog.credential,
      );
      toast.success("Board credential copied. Paste it at the hidden prompt.");
    } catch (error) {
      toast_error("Couldn't copy the board credential", error);
    }
  }

  registry.register({
    id: ACTION_IDS.canvas_issue_board,
    label: "Share Canvas with Agent",
    execute: async (...args: unknown[]) => {
      const tab_id =
        typeof args[0] === "string" ? args[0] : stores.tab.active_tab_id;
      if (
        !tab_id ||
        document_store.get_viewer_state(tab_id)?.source_view ||
        document_store.get_content_state(tab_id)?.is_dirty
      ) {
        toast.error(
          "Save your changes and open the .canvas file in Canvas view first.",
        );
        return;
      }
      let credential: string;
      try {
        credential = await canvas_service.issue_board(tab_id);
      } catch (error) {
        toast_error("Couldn't share the board", error);
        return;
      }
      await Promise.all([
        mcp_service.refresh_status(),
        mcp_service.refresh_setup_status(),
      ]);
      stores.ui.board_connect_dialog = { open: true, credential };
      await copy_board_credential();
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_copy_board_credential,
    label: "Copy Board Credential",
    when: board_connect_open,
    execute: copy_board_credential,
  });

  registry.register({
    id: ACTION_IDS.canvas_copy_board_command,
    label: "Copy Board Setup Command",
    when: board_connect_open,
    execute: async (command: unknown) => {
      if (typeof command !== "string") return;
      try {
        await input.services.clipboard.copy_text(command);
        toast.success("Command copied");
      } catch (error) {
        toast_error("Couldn't copy the command", error);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_start_board_server,
    label: "Start MCP Server for Board",
    when: board_connect_open,
    execute: async () => {
      await mcp_service.start();
      await mcp_service.refresh_setup_status();
      if (!mcp_store.is_running)
        toast_error("Couldn't start the MCP server", mcp_store.error);
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_close_board_connect,
    label: "Close Board Connection Steps",
    when: board_connect_open,
    execute: () => {
      stores.ui.board_connect_dialog = { open: false, credential: "" };
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_revoke_board,
    label: "Revoke Agent Board Access",
    execute: async () => {
      try {
        await canvas_service.revoke_board();
        toast.success("Board access revoked");
      } catch (error) {
        toast_error("Couldn't revoke board access", error);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_open,
    label: "Open Canvas",
    execute: async (...args: unknown[]) => {
      const file_path = args[0] as string;
      if (typeof file_path !== "string") return;

      const last_slash = file_path.lastIndexOf("/");
      const filename =
        last_slash >= 0 ? file_path.slice(last_slash + 1) : file_path;
      const type_of_name = file_path.endsWith(".excalidraw")
        ? "excalidraw"
        : "canvas";

      input.services.note.keep_unsaved_open_note();
      const tab = stores.tab.open_document_tab(
        file_path,
        filename,
        type_of_name,
      );
      // A drawing can have a name with no extension. Its tab has the type.
      const file_type =
        tab.kind === "document" && tab.file_type === "excalidraw"
          ? "excalidraw"
          : type_of_name;
      await canvas_service.open_canvas(tab.id, file_path, file_type);
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_close,
    label: "Close Canvas",
    execute: (...args: unknown[]) => {
      const tab_id = args[0] as string;
      canvas_service.close_canvas(tab_id);
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_save,
    label: "Save Canvas",
    execute: async (...args: unknown[]) => {
      const tab_id = args[0] as string;
      await canvas_service.save_canvas(tab_id);
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_add_card,
    label: "Add Board Card",
    execute: (tab, x, y) => {
      if (
        typeof tab !== "string" ||
        typeof x !== "number" ||
        typeof y !== "number" ||
        !Number.isFinite(x) ||
        !Number.isFinite(y)
      )
        return;
      canvas_service.add_card(tab, x, y);
    },
  });
  registry.register({
    id: ACTION_IDS.canvas_edit_text,
    label: "Edit Board Card",
    execute: (tab, id, text) => {
      if (
        typeof tab === "string" &&
        typeof id === "string" &&
        typeof text === "string"
      )
        canvas_service.edit_card(tab, id, { text });
    },
  });
  registry.register({
    id: ACTION_IDS.canvas_move_card,
    label: "Move Board Card",
    execute: (tab, id, x, y) => {
      if (
        typeof tab === "string" &&
        typeof id === "string" &&
        typeof x === "number" &&
        typeof y === "number" &&
        Number.isFinite(x) &&
        Number.isFinite(y)
      )
        canvas_service.edit_card(tab, id, { x, y });
    },
  });
  registry.register({
    id: ACTION_IDS.canvas_resize_card,
    label: "Resize Board Card",
    execute: (tab, id, width, height) => {
      if (
        typeof tab === "string" &&
        typeof id === "string" &&
        typeof width === "number" &&
        Number.isFinite(width) &&
        width > 0 &&
        typeof height === "number" &&
        Number.isFinite(height) &&
        height > 0
      )
        canvas_service.edit_card(tab, id, { width, height });
    },
  });
  registry.register({
    id: ACTION_IDS.canvas_connect,
    label: "Connect Board Items",
    execute: (tab, from, to, label) => {
      if (
        typeof tab === "string" &&
        typeof from === "string" &&
        typeof to === "string" &&
        (typeof label === "string" || label === undefined)
      )
        canvas_service.connect(tab, from, to, label);
    },
  });
  registry.register({
    id: ACTION_IDS.canvas_delete_item,
    label: "Delete Board Item",
    execute: (tab, id) => {
      if (typeof tab === "string" && typeof id === "string")
        canvas_service.delete_item(tab, id);
    },
  });
  for (const [id, label, redo] of [
    [ACTION_IDS.canvas_undo, "Undo Board Edit", false],
    [ACTION_IDS.canvas_redo, "Redo Board Edit", true],
  ] as const) {
    registry.register({
      id,
      label,
      execute: (tab) => {
        if (typeof tab === "string") canvas_service.step_history(tab, redo);
      },
    });
  }

  function request_create(
    file_type: "canvas" | "excalidraw",
    folder_path: string,
  ) {
    if (!stores.vault.vault) return;
    const template =
      stores.ui.editor_settings.default_note_name_template || "%Y-%m-%d-%H-%M";
    stores.ui.create_canvas_dialog = {
      open: true,
      file_type,
      folder_path,
      canvas_name: format_note_name(template, new Date(Date.now())),
    };
  }

  registry.register({
    id: ACTION_IDS.canvas_create_board,
    label: "New Board",
    execute: (folder) => {
      request_create(
        "canvas",
        typeof folder === "string" ? folder : stores.ui.selected_folder_path,
      );
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_create,
    label: "New Drawing",
    execute: async (path) => {
      if (typeof path === "string") {
        const vault_id = stores.vault.vault?.id;
        if (!vault_id) return;
        await canvas_service.create_drawing(vault_id, path);
        await registry.execute(ACTION_IDS.canvas_open, path);
      } else {
        request_create(
          "excalidraw",
          (stores.ui.editor_settings.attachment_folder || ".assets") +
            "/excalidraw",
        );
      }
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_update_create_name,
    label: "Update Canvas Name",
    execute: (...args: unknown[]) => {
      const name = args[0] as string;
      if (typeof name !== "string") return;
      stores.ui.create_canvas_dialog = {
        ...stores.ui.create_canvas_dialog,
        canvas_name: name,
      };
    },
  });

  let creating = false;
  registry.register({
    id: ACTION_IDS.canvas_confirm_create,
    label: "Confirm Canvas Create",
    execute: async () => {
      const vault_id = stores.vault.vault?.id;
      if (!vault_id) return;

      const dialog = stores.ui.create_canvas_dialog;
      if (!dialog.open || creating) return;
      const file_path = build_canvas_path(
        dialog.folder_path,
        dialog.canvas_name,
        dialog.file_type,
      );
      creating = true;
      try {
        if (dialog.file_type === "canvas") {
          await canvas_service.create_canvas(vault_id, file_path);
        } else {
          await canvas_service.create_drawing(vault_id, file_path);
        }
      } catch (error) {
        toast_error("Couldn't create " + file_path, error);
        return;
      } finally {
        creating = false;
      }
      stores.ui.create_canvas_dialog = { ...dialog, open: false };
      await registry.execute(ACTION_IDS.canvas_open, file_path);
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_cancel_create,
    label: "Cancel Canvas Create",
    execute: () => {
      stores.ui.create_canvas_dialog = {
        ...stores.ui.create_canvas_dialog,
        open: false,
      };
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_load_note_contents,
    label: "Load Note Contents",
    execute: async (...args: unknown[]) => {
      const tab_id = args[0] as string;
      if (typeof tab_id !== "string") return;
      await canvas_service.load_file_node_contents(tab_id);
    },
  });

  registry.register({
    id: ACTION_IDS.canvas_repair_refs,
    label: "Repair Canvas References",
    execute: async (moves: unknown) => {
      try {
        await canvas_service.repair_refs(moves as PathMove[]);
      } catch (error) {
        toast_error("Couldn't update the links in some boards", error);
      }
    },
  });
}
