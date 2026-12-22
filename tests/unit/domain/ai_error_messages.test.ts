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

  it("falls back to a generic message and preserves the raw error", () => {
    const raw = "AI server returned 500: internal error";
    const result = humanize_ai_error(raw, api_provider);
    expect(result.message).toBe(
      "LM Studio request failed — see logs for details.",
    );
    expect(result.detail).toBe(raw);
  });
});

describe("recognise_ai_error", () => {
  it("returns the explanation humanize_ai_error shows for a known failure", () => {
    const raw = "failed to spawn claude: No such file or directory";

    expect(recognise_ai_error(raw, cli_provider)).toBe(
      humanize_ai_error(raw, cli_provider).message,
    );
  });

  it("returns null where humanize_ai_error falls back to see logs", () => {
    const raw = "Carbide MCP server unavailable: boom";

    expect(recognise_ai_error(raw, cli_provider)).toBeNull();
    expect(humanize_ai_error(raw, cli_provider).message).toBe(
      "Claude Code request failed — see logs for details.",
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
  ])("for %s", (raw, provider, remedy) => {
    expect(ai_error_remedy(raw, provider)).toBe(remedy);
  });
});
