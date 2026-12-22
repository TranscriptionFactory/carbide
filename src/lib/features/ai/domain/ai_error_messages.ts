import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";

export type AiUserError = { message: string; detail: string };

const CLI_NOT_FOUND = /failed to spawn|cli not found/i;
const CLI_NOT_EXECUTABLE = /not executable/i;
const AUTH_FAILURE =
  /please run \/login|not logged in|invalid api key|api key not found|unauthorized/i;
const UNREACHABLE =
  /could not reach ai server|connection refused|connect(?:ion)? error|timed? ?out/i;
// The one sentinel every Rust channel emits when a run hits its timeout
// (`pipeline::TIMED_OUT_ERROR`). Matched exactly and before UNREACHABLE, whose
// "timed out" means a network timeout and blames the connection.
export const TIMED_OUT_ERROR = "Pipeline timed out";

export function describe_run_timeout(
  provider: AiProviderConfig,
  seconds: number | null,
): string {
  const limit =
    seconds === null
      ? "before the Execution Timeout"
      : `within ${String(seconds)} s`;
  return `${provider.name} did not finish ${limit} — raise the Execution Timeout in AI settings, or ask for a smaller change.`;
}

const CUT_REPLIES: Record<string, (name: string) => string> = {
  "The reply was cut off because the model reached its output limit": (name) =>
    `${name} reached its output limit before the reply was complete. Ask for a shorter reply, or raise the limit of the model.`,
  "The reply was cut off by the content filter of the AI server": (name) =>
    `The content filter of ${name} cut off the reply. Change the question, or choose another provider.`,
  "The AI server closed the stream before the reply was complete": (name) =>
    `${name} closed the connection before the reply was complete. Try again.`,
  "The AI server stopped the reply because of an error": (name) =>
    `${name} stopped the reply because of an error on its side. Try again.`,
};

const LOST_CONNECTION = /^Stream error:/;

export type AiErrorRemedy = "settings" | "terminal";

// Where the user can fix a known failure. Null when no place is certain.
export function ai_error_remedy(
  raw: string,
  provider: AiProviderConfig,
): AiErrorRemedy | null {
  if (CLI_NOT_EXECUTABLE.test(raw)) return "terminal";
  if (CLI_NOT_FOUND.test(raw) || raw === TIMED_OUT_ERROR) return "settings";
  if (AUTH_FAILURE.test(raw) || UNREACHABLE.test(raw)) {
    return provider.transport?.kind === "cli" ? "terminal" : "settings";
  }
  return null;
}

// Returns null when the error matches no known AI failure.
export function recognise_ai_error(
  raw: string,
  provider: AiProviderConfig,
): string | null {
  const cut_reply = CUT_REPLIES[raw];
  if (cut_reply) return cut_reply(provider.name);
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
  if (raw === TIMED_OUT_ERROR) return describe_run_timeout(provider, null);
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
  if (LOST_CONNECTION.test(raw)) {
    return `The connection to ${provider.name} was lost before the reply was complete. Try again.`;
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
