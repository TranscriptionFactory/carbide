import { describe, expect, it } from "vitest";
import {
  TUNNEL_PORT,
  agent_connect_steps,
  type AgentClient,
  type AgentHost,
} from "$lib/features/mcp/domain/agent_connect_steps";

const combinations: [AgentHost, AgentClient][] = [
  ["local", "codex"],
  ["local", "claude"],
  ["ssh", "codex"],
  ["ssh", "claude"],
];

describe("board_connect_steps", () => {
  it("points a local Codex agent at the running server port", () => {
    expect(agent_connect_steps("board", 4000, "local", "codex")).toEqual({
      tunnel: null,
      add_server:
        "codex mcp add carbide-board --url http://127.0.0.1:4000/mcp --bearer-token-env-var CARBIDE_BOARD_TOKEN",
      start_session:
        "set +x; read -rs -p 'Board credential: ' CARBIDE_BOARD_TOKEN && printf '\\n' && export CARBIDE_BOARD_TOKEN && codex",
    });
  });

  it("stores only the variable reference in the Claude Code project config", () => {
    const steps = agent_connect_steps("board", 4000, "local", "claude");
    const config = /'(.*)'$/.exec(steps.add_server)?.[1] ?? "";
    expect(
      steps.add_server.startsWith(
        "claude mcp add-json --scope project carbide-board '",
      ),
    ).toBe(true);
    expect(JSON.parse(config)).toEqual({
      type: "http",
      url: "http://127.0.0.1:4000/mcp",
      headers: { Authorization: "Bearer ${CARBIDE_BOARD_TOKEN}" },
    });
    expect(steps.start_session.endsWith("&& claude")).toBe(true);
  });

  it("tunnels an SSH agent's loopback port to the server port", () => {
    const steps = agent_connect_steps("board", 4000, "ssh", "codex");
    expect(steps.tunnel).toBe(
      `ssh -NT -o ExitOnForwardFailure=yes -R 127.0.0.1:${TUNNEL_PORT}:127.0.0.1:4000 user@agent-host`,
    );
    expect(steps.add_server).toContain(
      `--url http://127.0.0.1:${TUNNEL_PORT}/mcp`,
    );
  });

  it.each(combinations)(
    "keeps the credential prompt on one line so a paste cannot feed it (%s, %s)",
    (host, client) => {
      const steps = agent_connect_steps("board", 4000, host, client);
      for (const command of Object.values(steps)) {
        expect(command ?? "").not.toContain("\n");
      }
      expect(steps.start_session).toMatch(/read -rs .* && export /);
    },
  );
});
