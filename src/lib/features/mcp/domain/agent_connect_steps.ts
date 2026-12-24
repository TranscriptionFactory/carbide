export type AgentHost = "local" | "ssh";
export type AgentClient = "codex" | "claude";
export type AgentTargetKind = "board" | "vault";

export type AgentConnectSteps = {
  tunnel: string | null;
  add_server: string;
  start_session: string;
};

export const TUNNEL_PORT = "13457";

type AgentAccess = { server_name: string; token_env: string; prompt: string };

// The vault names match the entry that Carbide writes to .mcp.json, so the two
// ways to connect Claude Code make the same entry.
const ACCESS: Record<AgentTargetKind, AgentAccess> = {
  board: {
    server_name: "carbide-board",
    token_env: "CARBIDE_BOARD_TOKEN",
    prompt: "Board credential: ",
  },
  vault: {
    server_name: "carbide",
    token_env: "CARBIDE_MCP_TOKEN",
    prompt: "Carbide token: ",
  },
};

function add_server_command(
  { server_name, token_env }: AgentAccess,
  client: AgentClient,
  url: string,
): string {
  if (client === "codex") {
    return `codex mcp add ${server_name} --url ${url} --bearer-token-env-var ${token_env}`;
  }
  const config = JSON.stringify({
    type: "http",
    url,
    headers: { Authorization: `Bearer \${${token_env}}` },
  });
  return `claude mcp add-json --scope project ${server_name} '${config}'`;
}

export function agent_connect_steps(
  target: AgentTargetKind,
  port: number,
  host: AgentHost,
  client: AgentClient,
): AgentConnectSteps {
  const access = ACCESS[target];
  const { token_env, prompt } = access;
  const server_port = String(port);
  const agent_port = host === "ssh" ? TUNNEL_PORT : server_port;
  return {
    tunnel:
      host === "ssh"
        ? `ssh -NT -o ExitOnForwardFailure=yes -R 127.0.0.1:${TUNNEL_PORT}:127.0.0.1:${server_port} user@agent-host`
        : null,
    add_server: add_server_command(
      access,
      client,
      `http://127.0.0.1:${agent_port}/mcp`,
    ),
    start_session: `set +x; read -rs -p '${prompt}' ${token_env} && printf '\\n' && export ${token_env} && ${client}`,
  };
}
