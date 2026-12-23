import type { AssistantCitation } from "$lib/features/assistant/types/session";
import {
  MCP_TOOL_PREFIX,
  paths_from_call,
  to_vault_relative_path,
  type AgentToolCall,
} from "$lib/features/assistant/domain/agent_file_ops";

const CITATION_SOURCE_MCP_TOOLS = new Set(["read_note", "get_note_metadata"]);

const CITATION_SOURCE_BUILTIN_TOOLS = new Set(["Read"]);

export function is_citation_source_tool(name: string): boolean {
  if (name.startsWith(MCP_TOOL_PREFIX)) {
    return CITATION_SOURCE_MCP_TOOLS.has(name.slice(MCP_TOOL_PREFIX.length));
  }
  return CITATION_SOURCE_BUILTIN_TOOLS.has(name);
}

function title_from_path(note_path: string): string {
  const base = note_path.split("/").pop() ?? note_path;
  return path_without_extension(base);
}

function path_without_extension(note_path: string): string {
  return note_path.replace(/\.md$/i, "");
}

function is_inside_vault(path: string): boolean {
  if (/^(?:\/|~\/|[a-z]:\/)/i.test(path)) return false;
  let depth = 0;
  for (const segment of path.split("/")) {
    if (segment === "..") depth -= 1;
    else if (segment !== "" && segment !== ".") depth += 1;
    if (depth < 0) return false;
  }
  return true;
}

function with_folder_when_repeated(
  citations: AssistantCitation[],
): AssistantCitation[] {
  const counts = new Map<string, number>();
  for (const { title } of citations) {
    const key = title.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return citations.map((citation) =>
    (counts.get(citation.title.toLowerCase()) ?? 0) > 1
      ? { ...citation, title: path_without_extension(citation.note_path) }
      : citation,
  );
}

export function citations_from_tools(
  calls: AgentToolCall[],
  vault_path: string,
): AssistantCitation[] {
  const seen = new Set<string>();
  const citations: AssistantCitation[] = [];
  for (const call of calls) {
    if (call.ok !== true || !is_citation_source_tool(call.name)) continue;
    for (const path of paths_from_call(call)) {
      const note_path = to_vault_relative_path(vault_path, path);
      if (note_path === "" || seen.has(note_path)) continue;
      if (!is_inside_vault(note_path)) continue;
      seen.add(note_path);
      citations.push({
        index: citations.length + 1,
        note_path,
        title: title_from_path(note_path),
      });
    }
  }
  return with_folder_when_repeated(citations);
}
