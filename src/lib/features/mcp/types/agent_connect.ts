export type AgentConnectTarget =
  | { kind: "board"; path: string | null }
  | { kind: "vault"; path: string | null; claude_code_configured: boolean };

export type AgentServerState = "running" | "stopped" | "refused";
