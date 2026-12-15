import { PATH_KEYS } from "$lib/features/assistant/domain/agent_file_ops";
import { is_record } from "$lib/features/assistant/domain/proposal_storage";
import { is_placeholder_summary } from "$lib/features/assistant/types/tool_event_fold";

export type ToolInputField = { key: string; value: string };

export type ToolInputDisplay = {
  headline: string;
  fields: ToolInputField[];
};

const VAULT_KEY = "vault_id";
const CUT_MARK = "…";
const HEADLINE_KEYS = [...PATH_KEYS, "query", "url", "command"];
const MEMBER = /^\s*"((?:[^"\\]|\\.)*)"\s*:\s*([\s\S]*)$/;

function child_key(prefix: string, key: string): string {
  return prefix ? `${prefix}.${key}` : key;
}

function flatten(key: string, value: unknown): ToolInputField[] {
  if (is_record(value) && Object.keys(value).length > 0) {
    return members(key, value);
  }
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return [{ key, value: text }];
}

function members(
  prefix: string,
  record: Record<string, unknown>,
): ToolInputField[] {
  return Object.entries(record).flatMap(([key, inner]) =>
    flatten(child_key(prefix, key), inner),
  );
}

function parse_json(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function parse_object(text: string): Record<string, unknown> | null {
  const parsed = parse_json(text);
  return is_record(parsed) ? parsed : null;
}

function parse_string(text: string): string | null {
  const parsed = parse_json(text);
  return typeof parsed === "string" ? parsed : null;
}

// The index of what precedes a cut object's last member: the opening brace, or
// the last comma that sits directly inside it and outside any string.
function last_member_lead(text: string): number {
  let depth = 0;
  let in_string = false;
  let escaped = false;
  let lead = 0;
  for (let i = 0; i < text.length; i += 1) {
    const char = text.charAt(i);
    if (in_string) {
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') in_string = false;
    } else if (char === '"') in_string = true;
    else if (char === "{" || char === "[") depth += 1;
    else if (char === "}" || char === "]") depth -= 1;
    else if (char === "," && depth === 1) lead = i;
  }
  return lead;
}

// The cut can land after the closing quote, inside the text, or mid-escape.
function cut_string(raw: string): string {
  const body = raw.replace(/…$/, "");
  const text =
    parse_string(body.replace(/[}\]]+$/, "")) ??
    parse_string(`${body}"`) ??
    body.slice(1);
  return `${text}${CUT_MARK}`;
}

function cut_literal(raw: string): string {
  return `${raw.replace(/\}*…?$/, "")}${CUT_MARK}`;
}

function cut_member(tail: string, prefix: string): ToolInputField[] {
  const member = MEMBER.exec(tail);
  if (!member) return [{ key: prefix, value: cut_literal(tail.trim()) }];
  const [, name = "", value = ""] = member;
  const key = child_key(prefix, name);
  if (value.startsWith("{")) return cut_object(value, key);
  if (value.startsWith('"')) return [{ key, value: cut_string(value) }];
  return [{ key, value: cut_literal(value) }];
}

// A summary cut at the length cap no longer parses. Every member before the
// cut is still whole; the one the cut landed in is shown up to the cut and
// ends in the mark, so the list never reads as the whole input.
function cut_object(text: string, prefix: string): ToolInputField[] {
  const lead = last_member_lead(text);
  const whole = parse_object(`{${text.slice(1, lead)}}`);
  if (!whole) return [{ key: prefix, value: cut_literal(text) }];
  return [
    ...members(prefix, whole),
    ...cut_member(text.slice(lead + 1), prefix),
  ];
}

// The open vault's id is an opaque hash that says nothing, since a turn starts
// in that vault. Any other id, or one cut short of proving it is the open
// vault, means the call may be aimed elsewhere, and leads.
function with_vault_scope(
  fields: ToolInputField[],
  open_vault_id: string,
): ToolInputField[] {
  const vault = fields.find((field) => field.key === VAULT_KEY);
  if (!vault) return fields;
  const rest = fields.filter((field) => field !== vault);
  if (vault.value === open_vault_id) return rest;
  return [
    { key: "vault", value: `${vault.value} (not the open vault)` },
    ...rest,
  ];
}

function headline_of(fields: ToolInputField[]): string {
  const lead = HEADLINE_KEYS.map((key) =>
    fields.find((field) => field.key === key),
  ).find((field) => field !== undefined);
  return (lead ?? fields[0])?.value ?? "";
}

function read_fields(summary: string): ToolInputField[] | null {
  const parsed = parse_object(summary);
  if (parsed) return members("", parsed);
  const text = summary.trim();
  return text.startsWith("{") ? cut_object(text, "") : null;
}

// Summaries arrive as the tool's argument JSON, cut past a length cap.
export function display_tool_input(
  summary: string,
  open_vault_id: string,
): ToolInputDisplay {
  if (is_placeholder_summary(summary)) return { headline: "", fields: [] };
  const all = read_fields(summary);
  if (!all) return { headline: summary, fields: [] };
  const fields = with_vault_scope(all, open_vault_id);
  return { headline: headline_of(fields), fields };
}
