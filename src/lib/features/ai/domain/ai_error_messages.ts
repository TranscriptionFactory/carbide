import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import { strip_invoke_prefix } from "$lib/shared/utils/error_message";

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

export function describe_model_stall(
  provider: AiProviderConfig,
  seconds: number | null,
): string {
  const limit = seconds === null ? "" : ` for ${String(seconds)} s`;
  return `${provider.name} sent no output${limit}, so Carbide stopped the run — check the AI server, or raise the Execution Timeout in AI settings.`;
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

// The format of an HTTP failure from the Rust stream (`consume_sse_response`).
const HTTP_FAILURE = /^AI server returned (\d{3})[^:]*(?::\s*(.*))?$/s;
// The Rust stream keeps the end of a long body, so the start can be missing.
const HTML_BODY = /<\/?(?:html|body)\b/i;
const MAX_CAUSE_CHARS = 300;

function one_line(text: string): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > MAX_CAUSE_CHARS
    ? `${line.slice(0, MAX_CAUSE_CHARS)}…`
    : line;
}

type ServerErrorBody = {
  error?: string | { message?: unknown } | null;
  message?: unknown;
};

// Servers answer with `{error: {message}}`, `{error}`, `{message}` or text.
function server_reason(body: string): string {
  if (HTML_BODY.test(body)) return "";
  try {
    const parsed = JSON.parse(body) as ServerErrorBody | null;
    const error = parsed?.error;
    const reason =
      typeof error === "object" ? error?.message : (error ?? parsed?.message);
    return one_line(typeof reason === "string" ? reason : body);
  } catch {
    return one_line(body);
  }
}

function explain_http_status(status: number, name: string): string | null {
  if (status === 403) {
    return `${name} refused the request (403) — check the model and the permissions of your API key.`;
  }
  if (status === 404) {
    return `${name} did not find the model or the address (404) — check the model and the base URL in Settings.`;
  }
  if (status === 429) {
    return `${name} is limiting requests (429) — wait a minute, then try again. If this continues, check the usage limit of your account.`;
  }
  if (status >= 500) {
    return `${name} had a server error (${String(status)}) — wait a few minutes, then try again.`;
  }
  return null;
}

type HttpFailure = { status: number; message: string };

// Null for a status that has no explanation here, such as 401.
function read_http_failure(raw: string, name: string): HttpFailure | null {
  const match = HTTP_FAILURE.exec(raw);
  if (!match) return null;
  const status = Number(match[1]);
  const explanation = explain_http_status(status, name);
  if (!explanation) return null;
  const reason = server_reason(match[2] ?? "");
  return {
    status,
    message: reason ? `${explanation} The server said: ${reason}` : explanation,
  };
}

export type AiErrorRemedy = "settings" | "terminal";

// The last line that `RunKey::explain` in Rust adds when the key store failed.
const KEYCHAIN_NOTE = /\n(Keychain unavailable: [^\n]*)$/;

function split_keychain_note(raw: string): { error: string; note: string } {
  const match = KEYCHAIN_NOTE.exec(raw);
  if (!match) return { error: raw, note: "" };
  return { error: raw.slice(0, match.index), note: ` ${match[1] ?? ""}` };
}

// Where the user can fix a known failure. Null when no place is certain.
export function ai_error_remedy(
  raw_error: string,
  provider: AiProviderConfig,
): AiErrorRemedy | null {
  const raw = split_keychain_note(raw_error).error;
  // Read first: the reply of the server can contain words such as "timeout".
  const http_failure = read_http_failure(raw, provider.name);
  if (http_failure) {
    return http_failure.status === 403 || http_failure.status === 404
      ? "settings"
      : null;
  }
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
  const { error, note } = split_keychain_note(raw);
  const message = recognise_failure(error, provider);
  return message && message + note;
}

function recognise_failure(
  raw: string,
  provider: AiProviderConfig,
): string | null {
  const cut_reply = CUT_REPLIES[raw];
  if (cut_reply) return cut_reply(provider.name);
  const http_failure = read_http_failure(raw, provider.name);
  if (http_failure) return http_failure.message;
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

function describe_unknown_failure(raw: string, name: string): string {
  const cause = one_line(strip_invoke_prefix(raw));
  return cause ? `${name} request failed: ${cause}` : `${name} request failed.`;
}

export function humanize_ai_error(
  raw: string,
  provider: AiProviderConfig,
): AiUserError {
  const { error, note } = split_keychain_note(raw);
  const message =
    recognise_failure(error, provider) ??
    describe_unknown_failure(error, provider.name);
  return {
    message: message + note,
    detail: raw,
  };
}
