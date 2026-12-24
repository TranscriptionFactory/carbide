import type { AssistantMessage } from "$lib/features/assistant/types/session";
import { paths_changed_by } from "$lib/features/assistant/domain/agent_file_ops";

// A chat saved before replies held their own files has only the list of the
// session. There, the successful calls of a reply tell which entries it wrote.
export function message_changed_files(
  message: AssistantMessage,
  session_files: string[],
  vault_path: string,
): string[] {
  if (message.changed_files) return message.changed_files;
  const finished = (message.tool_events ?? []).filter(({ ok }) => ok === true);
  return paths_changed_by(finished, session_files, vault_path);
}
