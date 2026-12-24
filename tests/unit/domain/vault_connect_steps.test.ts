import { expect, it } from "vitest";
import { agent_connect_steps } from "$lib/features/mcp/domain/agent_connect_steps";
import { find_setting } from "$lib/features/settings/domain/settings_catalog";

it("connects Codex to the vault server with the name of the token variable", () => {
  expect(agent_connect_steps("vault", 3457, "local", "codex")).toEqual({
    tunnel: null,
    add_server:
      "codex mcp add carbide --url http://127.0.0.1:3457/mcp --bearer-token-env-var CARBIDE_MCP_TOKEN",
    start_session:
      "set +x; read -rs -p 'Carbide token: ' CARBIDE_MCP_TOKEN && printf '\\n' && export CARBIDE_MCP_TOKEN && codex",
  });
});

it("writes the authorization that the setup status of Claude Code expects", () => {
  const { add_server } = agent_connect_steps("vault", 3457, "ssh", "claude");
  expect(add_server).toContain("--scope project carbide '");
  const config: unknown = JSON.parse(/'(.*)'$/.exec(add_server)?.[1] ?? "");
  expect(config).toEqual({
    type: "http",
    url: "http://127.0.0.1:13457/mcp",
    headers: { Authorization: "Bearer ${CARBIDE_MCP_TOKEN}" },
  });
});

it("finds the setting that the dialog opens", () => {
  expect(find_setting("mcp_server")?.key).toBe("mcp_enabled");
});
