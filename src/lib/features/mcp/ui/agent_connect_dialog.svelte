<script lang="ts">
  import * as Dialog from "$lib/components/ui/dialog/index.js";
  import { Button } from "$lib/components/ui/button";
  import Copy from "@lucide/svelte/icons/copy";
  import {
    agent_connect_steps,
    type AgentClient,
    type AgentHost,
  } from "$lib/features/mcp/domain/agent_connect_steps";
  import type {
    AgentConnectTarget,
    AgentServerState,
  } from "$lib/features/mcp/types/agent_connect";

  interface Props {
    open: boolean;
    target: AgentConnectTarget;
    server_state: AgentServerState;
    port: number | null;
    on_copy_credential: () => void;
    on_copy_command: (command: string) => void;
    on_start_server: () => void;
    on_open_setting?: () => void;
    on_close: () => void;
  }

  let {
    open,
    target,
    server_state,
    port,
    on_copy_credential,
    on_copy_command,
    on_start_server,
    on_open_setting,
    on_close,
  }: Props = $props();

  let host = $state<AgentHost>("local");
  let client = $state<AgentClient>("codex");

  const hosts: [AgentHost, string][] = [
    ["local", "This machine"],
    ["ssh", "SSH host"],
  ];
  const clients: [AgentClient, string][] = [
    ["codex", "Codex"],
    ["claude", "Claude Code"],
  ];

  const board_name = $derived(
    (target.kind === "board" && target.path?.split("/").pop()) || "The board",
  );
  const secret_name = $derived(
    target.kind === "board" ? "credential" : "token",
  );
  const vault_folder = $derived(
    target.kind === "vault" && host === "local" ? target.path : null,
  );
  const is_already_added = $derived(
    vault_folder !== null &&
      target.kind === "vault" &&
      target.claude_code_configured &&
      client === "claude",
  );
  const steps = $derived(
    port === null ? null : agent_connect_steps(target.kind, port, host, client),
  );
  const shell = $derived(host === "ssh" ? "On the agent host" : "In Bash");
</script>

{#snippet choice(
  label: string,
  options: [string, string][],
  value: string,
  select: (value: string) => void,
)}
  <div role="group" aria-label={label} class="flex items-center gap-1">
    <span class="mr-1 text-sm text-muted-foreground">{label}</span>
    {#each options as [id, text] (id)}
      <Button
        size="sm"
        variant={value === id ? "default" : "outline"}
        aria-pressed={value === id}
        onclick={() => select(id)}>{text}</Button
      >
    {/each}
  </div>
{/snippet}

{#snippet command(label: string, text: string)}
  <div class="mt-1 flex items-start gap-2">
    <pre
      class="min-w-0 flex-1 overflow-x-auto rounded bg-muted p-2 text-xs"><code
        >{text}</code
      ></pre>
    <Button
      size="icon"
      variant="outline"
      aria-label={label}
      onclick={() => on_copy_command(text)}><Copy /></Button
    >
  </div>
{/snippet}

<Dialog.Root
  {open}
  onOpenChange={(value: boolean) => {
    if (!value) on_close();
  }}
>
  <Dialog.Content class="sm:max-w-2xl">
    <Dialog.Header>
      <Dialog.Title>Connect an agent</Dialog.Title>
      <Dialog.Description>
        {#if target.kind === "board"}
          {board_name} is shared and watch-only. The credential opens only this board.
          Revoke it from the board toolbar when the agent is done.
        {:else}
          The token opens every vault and every tool of Carbide. To give an
          agent one board only, open the board and select "Share Canvas with
          Agent".
        {/if}
      </Dialog.Description>
    </Dialog.Header>

    {#if server_state === "refused"}
      <div class="flex items-center justify-between gap-2 text-sm">
        <p role="alert">
          Carbide refuses agents outside the app, because the MCP server setting
          is off.
        </p>
        <Button size="sm" variant="outline" onclick={() => on_open_setting?.()}
          >Open the setting</Button
        >
      </div>
    {:else if server_state === "running"}
      <p class="text-sm text-muted-foreground">
        MCP server running{port === null ? "" : ` on port ${port}`}.
      </p>
    {:else}
      <div class="flex items-center justify-between gap-2 text-sm">
        <p role="alert">
          The MCP server is off, so agents can't reach {target.kind === "board"
            ? "the board"
            : "your notes"}.
        </p>
        <Button size="sm" variant="outline" onclick={on_start_server}
          >Start MCP server</Button
        >
      </div>
    {/if}

    <div class="flex flex-wrap gap-4">
      {@render choice(
        "Agent runs on",
        hosts,
        host,
        (id) => (host = id as AgentHost),
      )}
      {@render choice(
        "Client",
        clients,
        client,
        (id) => (client = id as AgentClient),
      )}
    </div>

    {#if steps}
      <ol class="min-w-0 list-decimal space-y-3 pl-5 text-sm">
        {#if steps.tunnel}
          <li>
            <p>
              On this machine, keep a tunnel open. Replace <code
                >user@agent-host</code
              > with your SSH destination.
            </p>
            {@render command("Copy tunnel command", steps.tunnel)}
          </li>
        {/if}
        <li>
          <p>
            {shell}, add the server once.
            {#if is_already_added}
              The folder <code class="break-all">{vault_folder}</code> already has
              a Carbide entry for Claude Code, so skip this step.
            {:else if client === "claude"}
              {#if vault_folder}
                Run it in <code class="break-all">{vault_folder}</code>.
              {/if}
              It writes <code>.mcp.json</code> in the current folder with the
              variable name, not the {secret_name}.
            {/if}
          </p>
          {@render command("Copy add-server command", steps.add_server)}
        </li>
        <li>
          <p>
            Start the agent{client === "claude" ? " in the same folder" : ""},
            then paste the {secret_name} at the hidden prompt.
          </p>
          {@render command("Copy start command", steps.start_session)}
          <Button
            size="sm"
            variant="outline"
            class="mt-2"
            onclick={on_copy_credential}>Copy {secret_name}</Button
          >
        </li>
      </ol>
    {/if}

    <Dialog.Footer>
      <Button onclick={on_close}>Done</Button>
    </Dialog.Footer>
  </Dialog.Content>
</Dialog.Root>
