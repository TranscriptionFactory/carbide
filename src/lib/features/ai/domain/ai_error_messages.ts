import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";

export type AiUserError = { message: string; detail: string };

const CLI_NOT_FOUND = /failed to spawn|cli not found/i;
const CLI_NOT_EXECUTABLE = /not executable/i;
const AUTH_FAILURE =
  /please run \/login|not logged in|invalid api key|api key not found|unauthorized/i;
const UNREACHABLE =
  /could not reach ai server|connection refused|connect(?:ion)? error|timed? ?out/i;
// Carbide's own run limit, as the blocking pipeline (TIMED_OUT_ERROR) and the
// streaming CLI (timeout_message) word it. Checked before UNREACHABLE, whose
// "timed out" means a network timeout and blames the connection.
const RUN_TIMEOUT = /^pipeline timed out$|did not finish within \d+s/i;

// Returns null when the error matches no known AI failure.
export function recognise_ai_error(
  raw: string,
  provider: AiProviderConfig,
): string | null {
  if (CLI_NOT_EXECUTABLE.test(raw)) {
    return `${provider.name} CLI was found but is not executable — run chmod +x on it or reinstall.`;
  }
  if (CLI_NOT_FOUND.test(raw)) {
    return `${provider.name} CLI not found — install it or choose another provider in Settings.`;
  }
  if (AUTH_FAILURE.test(raw)) {
    const command =
      provider.transport?.kind === "cli" ? provider.transport.command : null;
    return command
      ? `${provider.name} is not signed in — run \`${command}\` in a terminal to log in, then try again.`
      : `${provider.name} rejected the request — check your API key in Settings.`;
  }
  if (RUN_TIMEOUT.test(raw)) {
    return `${provider.name} did not finish within the Execution Timeout — raise it in AI settings, or ask for a smaller change.`;
  }
  if (UNREACHABLE.test(raw)) {
    if (provider.transport?.kind === "api") {
      return `Could not reach ${provider.name} at ${provider.transport.base_url} — make sure the server is running, or check the base URL in Settings.`;
    }
    // A CLI provider has no server Carbide connects to: a "connection"/"timeout"
    // error here is raised by the CLI's own backend (auth, model, endpoint), so
    // pointing at the network is misleading. Surface the raw output and the
    // local causes instead.
    const command =
      provider.transport?.kind === "cli" ? provider.transport.command : null;
    return command
      ? `${provider.name} could not reach its backend — check it is signed in (run \`${command}\`) and its model/endpoint are configured.`
      : `${provider.name} could not reach its backend — check its configuration.`;
  }
  return null;
}

export function humanize_ai_error(
  raw: string,
  provider: AiProviderConfig,
): AiUserError {
  return {
    message:
      recognise_ai_error(raw, provider) ??
      `${provider.name} request failed — see logs for details.`,
    detail: raw,
  };
}
