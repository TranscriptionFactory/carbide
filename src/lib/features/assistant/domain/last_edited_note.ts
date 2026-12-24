import type { AssistantToolEvent } from "$lib/features/assistant/types/session";
import {
  is_mutating_tool,
  MCP_TOOL_PREFIX,
  paths_from_call,
  to_vault_relative_path,
} from "$lib/features/assistant/domain/agent_file_ops";

export type EditedNote = { edit_id: string; note_path: string };

function changes_a_note(event: AssistantToolEvent): boolean {
  if (event.ok !== true || event.kind === "delete") return false;
  if (event.name.replace(MCP_TOOL_PREFIX, "") === "delete_note") return false;
  return (
    event.kind === "edit" ||
    event.kind === "move" ||
    is_mutating_tool(event.name)
  );
}

// An absolute path here is outside the vault, and "Follow" opens nothing there.
function is_vault_note(path: string): boolean {
  return (
    /\.md$/i.test(path) &&
    !/^(\/|[a-z]:)/i.test(path) &&
    !path.split("/").includes("..")
  );
}

// The note of the last finished edit. A rename names its new path last.
export function last_edited_note(
  events: AssistantToolEvent[],
  vault_path: string,
): EditedNote | null {
  for (const [index, event] of [...events.entries()].reverse()) {
    if (!changes_a_note(event)) continue;
    const note_path = paths_from_call(event)
      .map((path) => to_vault_relative_path(vault_path, path))
      .findLast(is_vault_note);
    if (note_path === undefined) continue;
    return { edit_id: `${event.id ?? ""}#${String(index)}`, note_path };
  }
  return null;
}
