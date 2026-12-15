export type ToolInputField = { key: string; value: string };

export type ToolInputDisplay = {
  headline: string;
  fields: ToolInputField[];
};

// The active vault's id is an opaque hash the user cannot check against
// anything; every agent turn already runs inside that vault.
const HIDDEN_KEYS = new Set(["vault_id"]);
const HEADLINE_KEYS = ["path", "query", "from", "to_path", "url", "command"];
const VAULT_ID_PAIR = /"vault_id"\s*:\s*"[^"]*"\s*,?\s*/g;
const STRING_PAIR = /"(\w+)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;

function scalar_text(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

function flatten(prefix: string, value: unknown): ToolInputField[] {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return [{ key: prefix, value: scalar_text(value) }];
  }
  return Object.entries(value).flatMap(([key, inner]) =>
    flatten(prefix ? `${prefix}.${key}` : key, inner),
  );
}

function parse_object(summary: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(summary);
    return parsed !== null &&
      typeof parsed === "object" &&
      !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

// A summary cut at the length cap no longer parses; its complete string
// pairs still read as fields, and the cut-off tail is dropped.
function salvage_string_pairs(summary: string): ToolInputField[] {
  return [...summary.matchAll(STRING_PAIR)].map(([, key = "", value = ""]) => ({
    key,
    value: parse_string_literal(value),
  }));
}

function parse_string_literal(escaped: string): string {
  try {
    return JSON.parse(`"${escaped}"`) as string;
  } catch {
    return escaped;
  }
}

function headline_of(fields: ToolInputField[]): string {
  const lead = HEADLINE_KEYS.map((key) =>
    fields.find((field) => field.key === key),
  ).find((field) => field !== undefined);
  return (lead ?? fields[0])?.value ?? "";
}

// Summaries arrive as the tool's argument JSON, truncated past a length cap.
export function display_tool_input(summary: string): ToolInputDisplay {
  const parsed = parse_object(summary);
  const fields = (
    parsed === null
      ? salvage_string_pairs(summary)
      : Object.entries(parsed).flatMap(([key, value]) => flatten(key, value))
  ).filter((field) => !HIDDEN_KEYS.has(field.key));
  if (fields.length > 0) return { headline: headline_of(fields), fields };
  const raw = summary.replace(VAULT_ID_PAIR, "").replace(/^\{\s*\}$/, "");
  return { headline: parsed === null ? raw : "", fields };
}
