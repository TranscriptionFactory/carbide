// An edit is a turn of the same conversation, so register_assistant_edit_actions
// shares this in-flight slot. One slot for each chat: a turn that runs in one
// chat must not block another.
export function chat_op_key(session_id: string | null): string {
  return session_id ? `rag.ask:${session_id}` : "rag.ask";
}
