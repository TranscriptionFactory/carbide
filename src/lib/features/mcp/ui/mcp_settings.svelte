<script lang="ts">
  import { Button } from "$lib/components/ui/button";
  import * as Switch from "$lib/components/ui/switch/index.js";
  import { use_app_context } from "$lib/app/context/app_context.svelte";
  import type { McpSetupStatus } from "$lib/features/mcp";
  import { ACTION_IDS } from "$lib/app";
  import { toast } from "$lib/shared/ui/toast";
  import { toast_error } from "$lib/shared/ui/error_toast";
  import CheckCircle from "@lucide/svelte/icons/check-circle";
  import XCircle from "@lucide/svelte/icons/x-circle";
  import RefreshCw from "@lucide/svelte/icons/refresh-cw";
  import Copy from "@lucide/svelte/icons/copy";

  type Props = {
    mcp_enabled: boolean;
    on_toggle_mcp: (enabled: boolean) => void;
  };

  let { mcp_enabled, on_toggle_mcp }: Props = $props();

  const { stores, services, action_registry } = use_app_context();

  // `mcp_enabled` is the draft of the settings page. The server follows the saved
  // setting.
  const mcp_status = $derived(
    stores.ui.editor_settings.mcp_enabled ? stores.mcp.status : "off",
  );
  const setup_status = $derived(stores.mcp.setup_status);

  let setup_loading = $state<string | null>(null);
  let setup_message = $state<string | null>(null);
  let regen_loading = $state(false);
  let cli_loading = $state(false);
  let token_copying = $state(false);

  $effect(() => {
    void services.mcp.refresh_setup_status();
  });

  async function setup_claude_desktop() {
    setup_loading = "desktop";
    setup_message = null;
    try {
      const result = await services.mcp.setup_claude_desktop();
      setup_message = result.message;
    } catch (e) {
      setup_message = `Failed: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      setup_loading = null;
    }
  }

  async function setup_claude_code() {
    const vault = stores.vault.vault;
    if (!vault) {
      setup_message = "No active vault. Open a vault first.";
      return;
    }
    setup_loading = "code";
    setup_message = null;
    try {
      const result = await services.mcp.setup_claude_code(vault.id);
      setup_message = result.message;
    } catch (e) {
      setup_message = `Failed: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      setup_loading = null;
    }
  }

  async function install_cli() {
    cli_loading = true;
    setup_message = null;
    try {
      const result = await services.mcp.install_cli();
      setup_message = result.message;
    } catch (e) {
      setup_message = `Failed: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      cli_loading = false;
    }
  }

  async function uninstall_cli() {
    cli_loading = true;
    setup_message = null;
    try {
      const result = await services.mcp.uninstall_cli();
      setup_message = result.message;
    } catch (e) {
      setup_message = `Failed: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      cli_loading = false;
    }
  }

  async function regenerate_token() {
    regen_loading = true;
    setup_message = null;
    try {
      await services.mcp.regenerate_token();
      await services.mcp.refresh_setup_status();
      setup_message =
        "Token regenerated. Re-configure clients to use the new token.";
    } catch (e) {
      setup_message = `Failed: ${e instanceof Error ? e.message : String(e)}`;
    } finally {
      regen_loading = false;
    }
  }

  async function copy_endpoint() {
    const url = `http://localhost:${setup_status?.httpPort ?? "3457"}/mcp`;
    await services.clipboard.copy_text(url);
    toast.success("Endpoint copied");
  }

  async function copy_token() {
    token_copying = true;
    try {
      const token = await services.mcp.read_token();
      await services.clipboard.copy_text(token);
      toast.success("Token copied");
    } catch (e) {
      toast_error("Couldn't copy the MCP token", e);
    } finally {
      token_copying = false;
    }
  }

  async function copy_stdio_command() {
    if (!setup_status?.cliPath) return;
    await services.clipboard.copy_text(`${setup_status.cliPath} mcp`);
    toast.success("Stdio command copied");
  }
</script>

<div class="McpSettings">
  <div class="McpSettings__row">
    <div class="McpSettings__label-group">
      <span class="McpSettings__label">Enable MCP Server</span>
      <span class="McpSettings__description"
        >Start the MCP server when a vault is opened, allowing AI assistants to
        access your notes</span
      >
    </div>
    <Switch.Root
      checked={mcp_enabled}
      onCheckedChange={(v: boolean) => on_toggle_mcp(v)}
    />
  </div>

  <div class="McpSettings__row">
    <div class="McpSettings__label-group">
      <span class="McpSettings__label">Server Status</span>
      <span class="McpSettings__description">
        {#if mcp_status === "running"}
          MCP server is running on port {setup_status?.httpPort ?? "3457"}
        {:else if mcp_status === "failed"}
          {stores.mcp.error}
        {:else if mcp_status === "off"}
          MCP server is off. External AI clients are refused.
        {:else}
          MCP server is not running
        {/if}
      </span>
    </div>
    <span
      class="McpSettings__status-badge"
      class:McpSettings__status-badge--running={mcp_status === "running"}
      class:McpSettings__status-badge--failed={mcp_status === "failed"}
    >
      {mcp_status}
    </span>
  </div>

  <div class="McpSettings__divider"></div>
  <h3 class="McpSettings__subheader">CLI</h3>

  <div class="McpSettings__row">
    <div class="McpSettings__label-group">
      <span class="McpSettings__label">
        {#if setup_status?.cliInstalled}
          <CheckCircle size={14} class="McpSettings__icon--ok" />
        {:else}
          <XCircle size={14} class="McpSettings__icon--missing" />
        {/if}
        Carbide CLI
      </span>
      <span class="McpSettings__description">
        {#if setup_status?.cliInstalled}
          Installed at ~/.local/bin/carbide
        {:else}
          Install the CLI to use Carbide from the terminal
        {/if}
      </span>
    </div>
    {#if setup_status?.cliInstalled}
      <Button
        variant="outline"
        size="sm"
        disabled={cli_loading}
        onclick={uninstall_cli}
      >
        {cli_loading ? "Removing..." : "Uninstall"}
      </Button>
    {:else}
      <Button
        variant="outline"
        size="sm"
        disabled={cli_loading}
        onclick={install_cli}
      >
        {cli_loading ? "Installing..." : "Install"}
      </Button>
    {/if}
  </div>

  <div class="McpSettings__divider"></div>
  <h3 class="McpSettings__subheader">Client Configuration</h3>

  <div class="McpSettings__row">
    <div class="McpSettings__label-group">
      <span class="McpSettings__label">Codex or Claude Code</span>
      <span class="McpSettings__description">
        Steps to connect an agent on this machine or on an SSH host
      </span>
    </div>
    <Button
      variant="outline"
      size="sm"
      onclick={() => void action_registry.execute(ACTION_IDS.mcp_open_connect)}
    >
      Connect an agent
    </Button>
  </div>

  <div class="McpSettings__row">
    <div class="McpSettings__label-group">
      <span class="McpSettings__label">
        {#if setup_status?.claudeDesktopConfigured}
          <CheckCircle size={14} class="McpSettings__icon--ok" />
        {:else}
          <XCircle size={14} class="McpSettings__icon--missing" />
        {/if}
        Claude Desktop
      </span>
      <span class="McpSettings__description">
        Write Carbide MCP entry to claude_desktop_config.json
      </span>
    </div>
    <Button
      variant="outline"
      size="sm"
      disabled={setup_loading === "desktop"}
      onclick={setup_claude_desktop}
    >
      {setup_loading === "desktop" ? "Configuring..." : "Configure"}
    </Button>
  </div>

  <div class="McpSettings__row">
    <div class="McpSettings__label-group">
      <span class="McpSettings__label">
        {#if setup_status?.claudeCodeConfigured}
          <CheckCircle size={14} class="McpSettings__icon--ok" />
        {:else}
          <XCircle size={14} class="McpSettings__icon--missing" />
        {/if}
        Claude Code
      </span>
      <span class="McpSettings__description">
        Write .mcp.json to the active vault directory
      </span>
    </div>
    <Button
      variant="outline"
      size="sm"
      disabled={setup_loading === "code"}
      onclick={setup_claude_code}
    >
      {setup_loading === "code" ? "Configuring..." : "Configure"}
    </Button>
  </div>

  <div class="McpSettings__divider"></div>
  <h3 class="McpSettings__subheader">Authentication</h3>

  <div class="McpSettings__row">
    <div class="McpSettings__label-group">
      <span class="McpSettings__label">Bearer Token</span>
      <span class="McpSettings__description">
        {#if setup_status?.tokenExists}
          Token exists at ~/.carbide/mcp-token
        {:else}
          No token found. Configure a client to auto-generate one.
        {/if}
      </span>
    </div>
    <Button
      variant="outline"
      size="sm"
      disabled={regen_loading}
      onclick={regenerate_token}
    >
      <RefreshCw size={14} class={regen_loading ? "animate-spin" : ""} />
      Regenerate
    </Button>
  </div>

  <div class="McpSettings__divider"></div>
  <h3 class="McpSettings__subheader">Connection Details</h3>

  <div class="McpSettings__row">
    <div class="McpSettings__label-group">
      <span class="McpSettings__label">HTTP Endpoint</span>
      <span class="McpSettings__description">
        http://localhost:{setup_status?.httpPort ?? "3457"}/mcp
      </span>
    </div>
    <Button variant="outline" size="sm" onclick={copy_endpoint}>
      <Copy size={14} />
      Copy
    </Button>
  </div>

  <div class="McpSettings__row">
    <div class="McpSettings__label-group">
      <span class="McpSettings__label">Bearer Token</span>
      <span class="McpSettings__description">
        Required for HTTP transport authentication
      </span>
    </div>
    <Button
      variant="outline"
      size="sm"
      disabled={token_copying}
      onclick={copy_token}
    >
      <Copy size={14} />
      {token_copying ? "Copying..." : "Copy"}
    </Button>
  </div>

  {#if setup_status?.cliInstalled && setup_status?.cliPath}
    <div class="McpSettings__row">
      <div class="McpSettings__label-group">
        <span class="McpSettings__label">Stdio Command</span>
        <span class="McpSettings__description">
          {setup_status.cliPath} mcp
        </span>
      </div>
      <Button variant="outline" size="sm" onclick={copy_stdio_command}>
        <Copy size={14} />
        Copy
      </Button>
    </div>
  {/if}

  <p class="McpSettings__hint">
    Use these details to configure any MCP-compatible client.
  </p>

  {#if setup_message}
    <p class="McpSettings__message">{setup_message}</p>
  {/if}
</div>

<style>
  .McpSettings {
    display: flex;
    flex-direction: column;
    gap: var(--space-3);
  }

  .McpSettings__row {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: var(--space-3);
    min-height: 2.5rem;
  }

  .McpSettings__label-group {
    display: flex;
    flex-direction: column;
    gap: var(--space-0-5);
    flex: 1;
    min-width: 0;
  }

  .McpSettings__label {
    font-size: var(--text-sm);
    font-weight: 500;
    color: var(--foreground);
    display: flex;
    align-items: center;
    gap: var(--space-1-5);
  }

  .McpSettings__description {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    line-height: 1.4;
  }

  .McpSettings__subheader {
    font-size: var(--text-sm);
    font-weight: 600;
    color: var(--foreground);
    margin: 0;
  }

  .McpSettings__divider {
    height: 1px;
    background-color: var(--border);
    margin: var(--space-1) 0;
  }

  .McpSettings__status-badge {
    font-size: var(--text-xs);
    padding: var(--space-0-5) var(--space-2);
    border-radius: var(--radius-full);
    background-color: var(--muted);
    color: var(--muted-foreground);
    text-transform: capitalize;
  }

  .McpSettings__status-badge--failed {
    background-color: var(--destructive);
    color: var(--destructive-foreground);
  }

  .McpSettings__status-badge--running {
    background-color: var(--interactive-bg);
    color: var(--interactive-text-on-bg);
  }

  .McpSettings__hint {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    margin: 0;
  }

  .McpSettings__message {
    font-size: var(--text-xs);
    color: var(--muted-foreground);
    padding: var(--space-2);
    background-color: var(--muted);
    border-radius: var(--radius-sm);
    margin: 0;
  }

  :global(.McpSettings__icon--ok) {
    color: var(--success, hsl(142 71% 45%));
  }

  :global(.McpSettings__icon--missing) {
    color: var(--muted-foreground);
  }
</style>
