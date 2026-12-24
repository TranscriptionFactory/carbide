import type {
  NativeEditOperation,
  NativeProposal,
  ToolKind,
} from "$lib/generated/bindings";
export type AgentToolCall = {
  id?: string;
  name: string;
  input_summary: string;
  paths?: string[];
  mutating?: boolean;
  kind?: ToolKind;
  // Whether the answer to a permission prompt kept the call from running.
  refused?: boolean;
  // Set from the terminal event. A tool that was denied, was unavailable, or
  // never reported an outcome still carries the paths its start announced, so
  // "the agent touched this file" and "the agent wrote this file" are not the
  // same set.
  ok?: boolean;
  // Whether the backend reported that the user answered yes to this very call.
  // Auto-approve and a standing grant let a call run with no such answer.
  approved?: boolean;
  // The proposals in the queue at the end of the call. One that is not here was
  // made later, so it already names its note by the path that the call left.
  queued_at_end?: ReadonlySet<string>;
  edit_operations?: NativeEditOperation[];
  proposals?: NativeProposal[];
};

export const MCP_TOOL_PREFIX = "mcp__carbide__";

const MUTATING_MCP_TOOLS = new Set([
  "create_note",
  "update_note",
  "edit_note",
  "delete_note",
  "append_note",
  "prepend_note",
  "ensure_frontmatter",
  "rename_note",
  "reindex",
  "create_checkpoint",
  "save_memory",
]);

const MUTATING_BUILTIN_TOOLS = new Set([
  "Write",
  "Edit",
  "MultiEdit",
  "NotebookEdit",
]);

export function tool_base_name(name: string): string {
  return name.replace(MCP_TOOL_PREFIX, "");
}

export function is_mutating_tool(name: string): boolean {
  if (name.startsWith(MCP_TOOL_PREFIX)) {
    return MUTATING_MCP_TOOLS.has(name.slice(MCP_TOOL_PREFIX.length));
  }
  return MUTATING_BUILTIN_TOOLS.has(name);
}

export function is_mutating_call(call: AgentToolCall): boolean {
  return call.mutating ?? is_mutating_tool(call.name);
}

// A shell command names no file that it writes, and one that failed can have
// written some. The checkpoint tool has the same kind and changes no note.
export function ran_shell_command(call: AgentToolCall): boolean {
  return (
    call.kind === "execute" &&
    call.refused !== true &&
    tool_base_name(call.name) !== "create_checkpoint"
  );
}

// Rollback scope. Only a call that reported success actually wrote, and only
// for such a call was a pre-rollback mtime captured — so this is exactly the
// set the staleness guard can defend. Anything weaker rolls a note back on the
// strength of a write that never happened.
export function is_successful_mutating_call(call: AgentToolCall): boolean {
  return call.ok === true && is_mutating_call(call);
}

// Kept in lockstep with PATH_KEYS in src-tauri/src/features/ai/tool_paths.rs;
// src-tauri/tests/mcp_mutating_parity.rs fails if the two lists diverge.
export const PATH_KEYS = [
  "file_path",
  "path",
  "old_path",
  "new_path",
  "notebook_path",
];

// input_summary is the tool input serialized as JSON, truncated to ~200 chars
// (contract with the Rust event normalizer); truncation can break the JSON.
// Only a fallback: harness events carry the paths structurally.
export function paths_from_summary(summary: string): string[] {
  const trimmed = summary.trim();
  if (trimmed === "") return [];
  if (!trimmed.startsWith("{")) return [trimmed];
  try {
    const input = JSON.parse(trimmed) as Record<string, unknown>;
    return PATH_KEYS.map((key) => input[key]).filter(
      (value): value is string => typeof value === "string" && value !== "",
    );
  } catch {
    return [];
  }
}

export function paths_from_call(call: AgentToolCall): string[] {
  if (call.paths && call.paths.length > 0) return call.paths;
  return paths_from_summary(call.input_summary);
}

// Harness CLIs run with the vault as cwd and report absolute paths, while the
// MCP tools report vault-relative ones. Everything downstream keys on relative.
export function to_vault_relative_path(
  vault_path: string,
  path: string,
): string {
  const normalized = path.replace(/\\/g, "/").replace(/^\.\//, "");
  const root = vault_path.replace(/\\/g, "/").replace(/\/+$/, "");
  if (root === "") return normalized;
  const prefix = `${root}/`;
  return normalized.toLowerCase().startsWith(prefix.toLowerCase())
    ? normalized.slice(prefix.length)
    : normalized;
}

export function vault_paths_from_call(
  call: AgentToolCall,
  vault_path: string,
): string[] {
  return paths_from_call(call).map((path) =>
    to_vault_relative_path(vault_path, path),
  );
}

function files_from_tools(
  calls: AgentToolCall[],
  vault_path: string,
  include: (call: AgentToolCall) => boolean,
): string[] {
  const paths: string[] = [];
  for (const call of calls) {
    if (!include(call)) continue;
    for (const path of vault_paths_from_call(call, vault_path)) {
      if (path !== "" && !paths.includes(path)) paths.push(path);
    }
  }
  return paths;
}

// Refresh scope, deliberately permissive: a mutating tool that failed halfway
// still left the vault stale, so the tree refresh and the resync of open notes
// must see it.
export function changed_files_from_tools(
  calls: AgentToolCall[],
  vault_path: string,
): string[] {
  return files_from_tools(calls, vault_path, is_mutating_call);
}

export function rollback_files_from_tools(
  calls: AgentToolCall[],
  vault_path: string,
): string[] {
  return files_from_tools(calls, vault_path, is_successful_mutating_call);
}

// The entries of a session's changed-files record that these calls name. A
// stored call keeps the path the agent reported, which can be absolute.
export function paths_changed_by(
  calls: (AgentToolCall & { kind?: string })[],
  changed_files: string[],
  vault_path: string,
): string[] {
  const named = new Set(
    calls
      .filter((call) => call.kind !== "read" && call.kind !== "search")
      .flatMap((call) => vault_paths_from_call(call, vault_path)),
  );
  return changed_files.filter((file) => named.has(file));
}
