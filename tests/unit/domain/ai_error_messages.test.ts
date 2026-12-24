import { describe, expect, it } from "vitest";
import {
  ai_error_remedy,
  humanize_ai_error,
  recognise_ai_error,
} from "$lib/features/ai/domain/ai_error_messages";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";

const cli_provider: AiProviderConfig = {
  id: "claude",
  name: "Claude Code",
  transport: { kind: "cli", command: "claude", args: [] },
};

const api_provider: AiProviderConfig = {
  id: "lmstudio",
  name: "LM Studio",
  transport: { kind: "api", base_url: "http://localhost:1234/v1" },
};

describe("humanize_ai_error", () => {
  it("maps spawn failures to a CLI-not-found message", () => {
    const result = humanize_ai_error(
      "Failed to spawn claude: No such file or directory (os error 2)",
      cli_provider,
    );
    expect(result.message).toBe(
      "Claude Code CLI not found — install it or choose another provider in Settings.",
    );
    expect(result.detail).toContain("Failed to spawn claude");
  });

  it("maps backend CLI-not-found errors the same way", () => {
    const result = humanize_ai_error("Claude Code CLI not found", cli_provider);
    expect(result.message).toContain("CLI not found — install it");
  });

  it("maps not-executable errors to a chmod hint", () => {
    const result = humanize_ai_error(
      "Claude Code: /home/u/bin/claude found but not executable",
      cli_provider,
    );
    expect(result.message).toBe(
      "Claude Code CLI was found but is not executable — run chmod +x on it or reinstall.",
    );
    expect(result.detail).toContain("not executable");
  });

  it("maps CLI auth failures to a terminal login hint", () => {
    const result = humanize_ai_error(
      "Invalid API key · Please run /login",
      cli_provider,
    );
    expect(result.message).toBe(
      "Claude Code is not signed in — run `claude` in a terminal to log in, then try again.",
    );
  });

  it("maps api auth failures to a settings hint", () => {
    const result = humanize_ai_error(
      "AI server returned 401 Unauthorized",
      api_provider,
    );
    expect(result.message).toBe(
      "LM Studio rejected the request — check your API key in Settings.",
    );
  });

  it("maps connection refused to an unreachable message naming the base URL", () => {
    const result = humanize_ai_error(
      "Could not reach AI server: error sending request: Connection refused (os error 111)",
      api_provider,
    );
    expect(result.message).toBe(
      "Could not reach LM Studio at http://localhost:1234/v1 — make sure the server is running, or check the base URL in Settings.",
    );
    expect(result.detail).toContain("Connection refused");
  });

  it("maps timeouts to an unreachable message", () => {
    const result = humanize_ai_error(
      "Stream error: operation timed out",
      api_provider,
    );
    expect(result.message).toContain("Could not reach LM Studio at");
  });

  it("maps the run-timeout sentinel to the Execution Timeout setting, not the network", () => {
    expect(humanize_ai_error("Pipeline timed out", cli_provider)).toEqual({
      message:
        "Claude Code did not finish before the Execution Timeout — raise the Execution Timeout in AI settings, or ask for a smaller change.",
      detail: "Pipeline timed out",
    });
  });

  it("points CLI providers at local causes, not the network", () => {
    const result = humanize_ai_error("connection refused", cli_provider);
    expect(result.message).toBe(
      "Claude Code could not reach its backend — check it is signed in (run `claude`) and its model/endpoint are configured.",
    );
  });

  it.each([
    [
      "Claude's rejected model",
      "There's an issue with the selected model (opus-9). It may not exist or you may not have access to it.",
      "Claude Code request failed: There's an issue with the selected model (opus-9). It may not exist or you may not have access to it.",
    ],
    [
      "a reply on several lines",
      "Error: boom\n\n  at step 2\n",
      "Claude Code request failed: Error: boom at step 2",
    ],
    [
      "a failed command",
      "tauri invoke failed: ai_stream_start: no such provider",
      "Claude Code request failed: no such provider",
    ],
    ["no text", "", "Claude Code request failed."],
  ])("names the cause of an unknown failure: %s", (_name, raw, message) => {
    expect(humanize_ai_error(raw, cli_provider)).toEqual({
      message,
      detail: raw,
    });
  });

  it("shortens a long cause and keeps the full text as detail", () => {
    const raw = "x".repeat(800);
    const result = humanize_ai_error(raw, cli_provider);

    expect(result.message).toBe(
      `Claude Code request failed: ${"x".repeat(300)}…`,
    );
    expect(result.detail).toBe(raw);
  });
});

// The raw strings have the format of `consume_sse_response` in stream.rs.
describe("an HTTP error of the AI server", () => {
  const REFUSED =
    "LM Studio refused the request (403) — check the model and the permissions of your API key.";
  const NOT_FOUND =
    "LM Studio did not find the model or the address (404) — check the model and the base URL in Settings.";
  const LIMITED =
    "LM Studio is limiting requests (429) — wait a minute, then try again. If this continues, check the usage limit of your account.";
  const server_error = (status: number) =>
    `LM Studio had a server error (${String(status)}) — wait a few minutes, then try again.`;

  it.each([
    ["AI server returned 403 Forbidden", REFUSED],
    ["AI server returned 404 Not Found", NOT_FOUND],
    ["AI server returned 429 Too Many Requests", LIMITED],
    ["AI server returned 500 Internal Server Error", server_error(500)],
    ["AI server returned 503 Service Unavailable", server_error(503)],
    ["AI server returned 504 Gateway Timeout", server_error(504)],
    ["AI server returned 529 <unknown status code>", server_error(529)],
    [
      'AI server returned 404 Not Found: {"error":{"message":"model \'qwen9\' not found","type":"not_found_error"}}',
      `${NOT_FOUND} The server said: model 'qwen9' not found`,
    ],
    [
      'AI server returned 500 Internal Server Error: {"error":"model requires more system memory"}',
      `${server_error(500)} The server said: model requires more system memory`,
    ],
    [
      'AI server returned 403 Forbidden: {"message":"Unauthorized region"}',
      `${REFUSED} The server said: Unauthorized region`,
    ],
    [
      "AI server returned 429 Too Many Requests: slow\ndown",
      `${LIMITED} The server said: slow down`,
    ],
    [
      "AI server returned 502 Bad Gateway: <html><body>nginx</body></html>",
      server_error(502),
    ],
    [
      "AI server returned 502 Bad Gateway: r: #999}</style><p>error</p></body></html>",
      server_error(502),
    ],
  ])("explains %s", (raw, message) => {
    expect(humanize_ai_error(raw, api_provider)).toEqual({
      message,
      detail: raw,
    });
  });

  it("names the cause of a status with no explanation of its own", () => {
    expect(
      humanize_ai_error(
        "AI server returned 402 Payment Required: no credit",
        api_provider,
      ).message,
    ).toBe(
      "LM Studio request failed: AI server returned 402 Payment Required: no credit",
    );
  });
});

describe("recognise_ai_error", () => {
  it("returns the explanation humanize_ai_error shows for a known failure", () => {
    const raw = "failed to spawn claude: No such file or directory";

    expect(recognise_ai_error(raw, cli_provider)).toBe(
      humanize_ai_error(raw, cli_provider).message,
    );
  });

  it("returns null where humanize_ai_error only repeats the cause", () => {
    const raw = "Carbide MCP server unavailable: boom";

    expect(recognise_ai_error(raw, cli_provider)).toBeNull();
    expect(humanize_ai_error(raw, cli_provider).message).toBe(
      "Claude Code request failed: Carbide MCP server unavailable: boom",
    );
  });
});

describe("a reply that was cut off", () => {
  it.each([
    [
      "The reply was cut off because the model reached its output limit",
      "LM Studio reached its output limit before the reply was complete. Ask for a shorter reply, or raise the limit of the model.",
    ],
    [
      "The reply was cut off by the content filter of the AI server",
      "The content filter of LM Studio cut off the reply. Change the question, or choose another provider.",
    ],
    [
      "The AI server closed the stream before the reply was complete",
      "LM Studio closed the connection before the reply was complete. Try again.",
    ],
    [
      "The AI server stopped the reply because of an error",
      "LM Studio stopped the reply because of an error on its side. Try again.",
    ],
    [
      "Stream error: error decoding response body",
      "The connection to LM Studio was lost before the reply was complete. Try again.",
    ],
  ])("names the cause of: %s", (raw, message) => {
    expect(humanize_ai_error(raw, api_provider)).toEqual({
      message,
      detail: raw,
    });
  });
});

describe("ai_error_remedy", () => {
  it.each([
    ["Failed to spawn claude: No such file", cli_provider, "settings"],
    ["claude found but not executable", cli_provider, "terminal"],
    ["Please run /login", cli_provider, "terminal"],
    ["AI server returned 401 Unauthorized", api_provider, "settings"],
    ["Connection refused (os error 111)", api_provider, "settings"],
    ["Connection error", cli_provider, "terminal"],
    ["Pipeline timed out", cli_provider, "settings"],
    ["segfault", cli_provider, null],
    ["AI server returned 403 Forbidden", api_provider, "settings"],
    ["AI server returned 404 Not Found: timeout", api_provider, "settings"],
    ["AI server returned 429 Too Many Requests", api_provider, null],
    ["AI server returned 504 Gateway Timeout", api_provider, null],
  ])("for %s", (raw, provider, remedy) => {
    expect(ai_error_remedy(raw, provider)).toBe(remedy);
  });
});

describe("a run that could not read the key store", () => {
  const NOTE =
    "Keychain unavailable: Couldn't access platform storage: connection refused. The request used no API key.";

  it.each([
    [
      'AI server returned 401 Unauthorized: {"error":{"message":"No key"}}',
      "LM Studio rejected the request — check your API key in Settings.",
      "settings",
    ],
    [
      'AI server returned 403 Forbidden: {"error":{"message":"No key"}}',
      "LM Studio refused the request (403) — check the model and the permissions of your API key. The server said: No key",
      "settings",
    ],
    [
      "Could not reach AI server: error sending request",
      "Could not reach LM Studio at http://localhost:1234/v1 — make sure the server is running, or check the base URL in Settings.",
      "settings",
    ],
    ["AI server returned 400 Bad Request", null, null],
  ])("adds the cause to: %s", (error, message, remedy) => {
    const raw = `${error}\n${NOTE}`;
    expect(recognise_ai_error(raw, api_provider)).toBe(
      message && `${message} ${NOTE}`,
    );
    expect(humanize_ai_error(raw, api_provider)).toEqual({
      message: `${humanize_ai_error(error, api_provider).message} ${NOTE}`,
      detail: raw,
    });
    expect(ai_error_remedy(raw, api_provider)).toBe(remedy);
  });
});
