export type AgentHost = "local" | "ssh";
export type AgentClient = "codex" | "claude";

export type BoardConnectSteps = {
  tunnel: string | null;
  add_server: string;
  start_session: string;
};

export const BOARD_TUNNEL_PORT = "13457";
const SERVER_NAME = "carbide-board";
const TOKEN_ENV = "CARBIDE_BOARD_TOKEN";

function add_server_command(client: AgentClient, url: string): string {
  if (client === "codex") {
    return `codex mcp add ${SERVER_NAME} --url ${url} --bearer-token-env-var ${TOKEN_ENV}`;
  }
  const config = JSON.stringify({
    type: "http",
    url,
    headers: { Authorization: `Bearer \${${TOKEN_ENV}}` },
  });
  return `claude mcp add-json --scope project ${SERVER_NAME} '${config}'`;
}

export function board_connect_steps(
  port: number,
  host: AgentHost,
  client: AgentClient,
): BoardConnectSteps {
  const server_port = String(port);
  const agent_port = host === "ssh" ? BOARD_TUNNEL_PORT : server_port;
  return {
    tunnel:
      host === "ssh"
        ? `ssh -NT -o ExitOnForwardFailure=yes -R 127.0.0.1:${BOARD_TUNNEL_PORT}:127.0.0.1:${server_port} user@agent-host`
        : null,
    add_server: add_server_command(
      client,
      `http://127.0.0.1:${agent_port}/mcp`,
    ),
    start_session: `set +x; read -rs -p 'Board credential: ' ${TOKEN_ENV} && printf '\\n' && export ${TOKEN_ENV} && ${client}`,
  };
}
