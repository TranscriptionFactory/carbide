/** The message is for the user. The command name is only for the details. */
export class InvokeError extends Error {
  constructor(
    readonly command: string,
    message: string,
  ) {
    super(message);
  }
}

export function error_message(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return "Unknown error";
}

export function strip_invoke_prefix(message: string): string {
  return message.replace(/^tauri invoke failed: [^:]+: /, "");
}

export type DescribedError = {
  message: string;
  hint: string | null;
  details: string;
};

const ERROR_HINTS: { pattern: RegExp; hint: string }[] = [
  {
    pattern:
      /no such file|(?:file|path|directory) not found|does not exist|os error 2\b|enoent/i,
    hint: "The file may have been moved or deleted.",
  },
  {
    pattern:
      /permission denied|access is denied|operation not permitted|os error (?:1|13)\b|eacces|eperm/i,
    hint: "Check that Carbide is allowed to access this location.",
  },
  {
    pattern: /already exists|os error 17\b|eexist/i,
    hint: "Choose a different name or location.",
  },
  {
    pattern:
      /network is unreachable|could not resolve|failed to lookup|dns error|enotfound|failed to fetch|connection refused/i,
    hint: "Check your network connection and try again.",
  },
];

function raw_error_text(err: unknown): string {
  if (err instanceof InvokeError)
    return `tauri invoke failed: ${err.command}: ${err.message}`;
  if (err instanceof Error || typeof err === "string")
    return error_message(err);
  try {
    return JSON.stringify(err) ?? String(err);
  } catch {
    return String(err);
  }
}

export function describe_error(err: unknown): DescribedError {
  const details = raw_error_text(err);
  const message = strip_invoke_prefix(error_message(err)).trim();
  const hint =
    ERROR_HINTS.find((entry) => entry.pattern.test(details))?.hint ?? null;
  return { message: message || "Unknown error", hint, details };
}
