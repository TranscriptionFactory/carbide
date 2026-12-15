import { PATH_KEYS } from "$lib/features/assistant/domain/agent_file_ops";
import { is_record } from "$lib/features/assistant/domain/proposal_storage";
import { is_placeholder_summary } from "$lib/features/assistant/types/tool_event_fold";

export type ToolInputField = { key: string; value: string };

export type ToolInputDisplay = {
  headline: string;
  fields: ToolInputField[];
};

// The active vault's id is an opaque hash the user cannot check against
// anything; every agent turn already runs inside that vault.
const HIDDEN_KEY = "vault_id";
const HEADLINE_KEYS = [...PATH_KEYS, "query", "url", "command"];
const VAULT_ID_PAIR = /"vault_id"\s*:\s*"[^"]*"\s*,?\s*/g;
const STRING_PAIR = /"(\w+)"\s*:\s*"((?:[^"\\]|\\.)*)"/g;

function flatten(prefix: string, value: unknown): ToolInputField[] {
  if (!is_record(value)) {
    const text = typeof value === "string" ? value : JSON.stringify(value);
    return [{ key: prefix, value: text }];
  }
  return Object.entries(value).flatMap(([key, inner]) =>
    flatten(prefix ? `${prefix}.${key}` : key, inner),
  );
}

function parse_object(summary: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(summary);
    return is_record(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function parse_string_literal(escaped: string): string {
  try {
    return JSON.parse(`"${escaped}"`) as string;
  } catch {
    return escaped;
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

function headline_of(fields: ToolInputField[]): string {
  const lead = HEADLINE_KEYS.map((key) =>
    fields.find((field) => field.key === key),
  ).find((field) => field !== undefined);
  return (lead ?? fields[0])?.value ?? "";
}

// Summaries arrive as the tool's argument JSON, truncated past a length cap.
export function display_tool_input(summary: string): ToolInputDisplay {
  if (is_placeholder_summary(summary)) return { headline: "", fields: [] };
  const parsed = parse_object(summary);
  const fields = (
    parsed ? flatten("", parsed) : salvage_string_pairs(summary)
  ).filter((field) => field.key !== HIDDEN_KEY);
  if (parsed || fields.length > 0) {
    return { headline: headline_of(fields), fields };
  }
  return { headline: summary.replace(VAULT_ID_PAIR, ""), fields };
}
