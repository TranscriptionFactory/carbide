import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { ActionRegistrationInput } from "$lib/app/action_registry/action_registration_input";
import type { McpService } from "$lib/features/mcp/application/mcp_service";
import type { McpStore } from "$lib/features/mcp/state/mcp_store.svelte";
import { toast } from "$lib/shared/ui/toast";
import { toast_error } from "$lib/shared/ui/error_toast";

export function register_mcp_actions(
  input: ActionRegistrationInput & {
    mcp_service: McpService;
    mcp_store: McpStore;
  },
) {
  const { registry, stores, services, mcp_service, mcp_store } = input;

  const is_open = () => stores.ui.mcp_connect_dialog.open;

  function close() {
    stores.ui.mcp_connect_dialog = { open: false };
  }

  registry.register({
    id: ACTION_IDS.mcp_open_connect,
    label: "Connect an Agent",
    execute: async () => {
      await Promise.all([
        mcp_service.refresh_status(),
        mcp_service.refresh_setup_status(),
      ]);
      stores.ui.mcp_connect_dialog = { open: true };
    },
  });

  registry.register({
    id: ACTION_IDS.mcp_copy_connect_token,
    label: "Copy MCP Token",
    when: is_open,
    execute: async () => {
      try {
        const token = await mcp_service.read_token();
        await services.clipboard.copy_text(token);
        toast.success("Token copied. Paste it at the hidden prompt.");
      } catch (error) {
        toast_error("Couldn't copy the MCP token", error);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.mcp_copy_connect_command,
    label: "Copy MCP Setup Command",
    when: is_open,
    execute: async (command: unknown) => {
      if (typeof command !== "string") return;
      try {
        await services.clipboard.copy_text(command);
        toast.success("Command copied");
      } catch (error) {
        toast_error("Couldn't copy the command", error);
      }
    },
  });

  registry.register({
    id: ACTION_IDS.mcp_start_connect_server,
    label: "Start MCP Server for Agent",
    when: is_open,
    execute: async () => {
      await mcp_service.start();
      await mcp_service.refresh_setup_status();
      if (!mcp_store.is_running)
        toast_error("Couldn't start the MCP server", mcp_store.error);
    },
  });

  registry.register({
    id: ACTION_IDS.mcp_open_connect_setting,
    label: "Open MCP Server Setting",
    when: is_open,
    execute: async () => {
      close();
      await registry.execute(ACTION_IDS.settings_open, "mcp_server");
    },
  });

  registry.register({
    id: ACTION_IDS.mcp_close_connect,
    label: "Close Agent Connection Steps",
    when: is_open,
    execute: close,
  });
}
