export class RpcTimeoutError extends Error {
  constructor(
    public readonly method: string,
    public readonly timeout_ms: number,
  ) {
    super(`RPC call "${method}" timed out after ${String(timeout_ms)}ms`);
    this.name = "RpcTimeoutError";
  }
}

const LONG_METHODS = new Set([
  "vault.read",
  "vault.create",
  "vault.modify",
  "vault.delete",
  "vault.list",
  "export.save_binary",
  "network.fetch",
  "sidecar.start",
  "sidecar.stop",
  "sidecar.status",
]);

const DEFAULT_TIMEOUT_MS = 5_000;
const LONG_TIMEOUT_MS = 30_000;
const SIDECAR_CALL_TIMEOUT_MS = 120_000;
// `rag_query` gives its own answer after 50 s, which has to arrive first.
const MCP_TIMEOUT_MS = 60_000;

// null: the call has no limit here. An AI run ends by the Execution Timeout.
// `_rpc_timeout` in `carbide_plugin_api.js` holds the same limits.
export function get_rpc_timeout(method: string): number | null {
  if (method.startsWith("ai.")) return null;
  if (method.startsWith("mcp.")) return MCP_TIMEOUT_MS;
  if (method === "sidecar.call_tool") return SIDECAR_CALL_TIMEOUT_MS;
  return LONG_METHODS.has(method) ? LONG_TIMEOUT_MS : DEFAULT_TIMEOUT_MS;
}

export function with_timeout<T>(
  promise: Promise<T>,
  method: string,
  timeout_ms?: number,
): Promise<T> {
  const ms = timeout_ms ?? get_rpc_timeout(method);
  if (ms === null) return promise;

  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new RpcTimeoutError(method, ms));
    }, ms);

    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error as Error);
      },
    );
  });
}
