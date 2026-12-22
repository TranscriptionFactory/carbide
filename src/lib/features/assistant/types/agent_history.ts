import type {
  AssistantMessage,
  AssistantToolEvent,
} from "$lib/features/assistant/types/session";
import { tool_event_status } from "$lib/features/assistant/types/tool_event_fold";

export type AgentHistoryToolCall = {
  id: string;
  name: string;
  arguments: string;
};

// The replay shape an agent turn sends back to the provider. Declared here
// rather than reusing the text channel's AiMessage, which has no "tool" role
// and so cannot express a replayed tool call at all. Kept distinct from
// AssistantToolCall on purpose: this one mirrors the wire, that one is the
// session model, and they coincide today only by accident.
export type AgentHistoryMessage = {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  tool_calls?: AgentHistoryToolCall[];
  tool_call_id?: string;
};

const MAX_REPLAY_MESSAGES = 40;
const MAX_REPLAY_TOOLS = 50;
const MAX_REPLAY_TOOL_TEXT = 200;

// Turn edits become proposals, so a note can hold its old text after an "ok".
const TOOL_RECORD_HEADER =
  "Tools that ran in this turn (an edit can still wait for the user's review):";

function one_line(text: string): string {
  return text.replace(/\s+/g, " ").trim().slice(0, MAX_REPLAY_TOOL_TEXT);
}

function tool_result_label(event: AssistantToolEvent): string {
  const status = tool_event_status(event);
  if (status === "completed") return "ok";
  if (status === "running") return "not finished";
  return event.result_summary
    ? `failed (${one_line(event.result_summary)})`
    : "failed";
}

function tool_record_line(event: AssistantToolEvent): string {
  const target = event.paths?.length
    ? event.paths.join(", ")
    : one_line(event.input_summary);
  return `- ${`${event.name} ${target}`.trim()}: ${tool_result_label(event)}`;
}

// Text and not tool-call pairs: a stored event has no full arguments and no
// full result, and a provider rejects a call that has no matching result.
function tool_record(events: AssistantToolEvent[]): string {
  if (events.length === 0) return "";
  const earlier = events.length - MAX_REPLAY_TOOLS;
  return [
    TOOL_RECORD_HEADER,
    ...(earlier > 0 ? [`- ${String(earlier)} earlier calls, not listed`] : []),
    ...events.slice(-MAX_REPLAY_TOOLS).map(tool_record_line),
  ].join("\n");
}

function reply_content(message: AssistantMessage): string {
  return [message.content, tool_record(message.tool_events ?? [])]
    .filter((part) => part !== "")
    .join("\n\n");
}

// A provider can reject an assistant message that has no content.
function is_empty_reply(message: AgentHistoryMessage): boolean {
  return (
    message.role === "assistant" &&
    message.content.trim() === "" &&
    !message.tool_calls
  );
}

function to_history_message(message: AssistantMessage): AgentHistoryMessage {
  const mapped: AgentHistoryMessage = {
    role: message.role,
    content:
      message.role === "assistant" ? reply_content(message) : message.content,
  };
  if (message.role === "assistant" && message.tool_calls?.length) {
    mapped.tool_calls = message.tool_calls.map((call) => ({
      id: call.id,
      name: call.name,
      arguments: call.arguments,
    }));
  }
  if (message.role === "tool" && message.tool_call_id) {
    mapped.tool_call_id = message.tool_call_id;
  }
  return mapped;
}

function drop_orphan_tool_prefix(
  messages: AgentHistoryMessage[],
): AgentHistoryMessage[] {
  let start = 0;
  while (messages[start]?.role === "tool") start += 1;
  return messages.slice(start);
}

export function session_messages_to_history(
  messages: AssistantMessage[],
): AgentHistoryMessage[] {
  const mapped = messages
    .map(to_history_message)
    .filter((message) => !is_empty_reply(message));
  return drop_orphan_tool_prefix(mapped.slice(-MAX_REPLAY_MESSAGES));
}
