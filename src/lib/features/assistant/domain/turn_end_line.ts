import type {
  AssistantMessage,
  AssistantToolEvent,
} from "$lib/features/assistant/types/session";
import { tool_event_status } from "$lib/features/assistant/types/tool_event_fold";
import { classify_outcome } from "$lib/features/assistant/domain/permission_outcome";
import { format_wait_elapsed } from "$lib/features/assistant/domain/format_wait_elapsed";

function is_denied(event: AssistantToolEvent): boolean {
  const resolved = event.permission?.resolved;
  return (
    resolved !== undefined && classify_outcome(resolved.outcome) === "denied"
  );
}

function outcome_text(message: AssistantMessage): string | null {
  const { duration_ms } = message;
  if (duration_ms === undefined) {
    return message.stopped ? "Stopped before the end" : null;
  }
  const elapsed = format_wait_elapsed(duration_ms);
  if (message.error) return `Failed after ${elapsed}`;
  return `${message.stopped ? "Stopped" : "Finished"} after ${elapsed}`;
}

// One line for the end of a turn. A folded tool group hides its failures, so
// the line counts them. Null when there is nothing to say.
export function turn_end_line(message: AssistantMessage): string | null {
  if (message.role !== "assistant" || message.notice) return null;
  const events = message.tool_events ?? [];
  const denied = events.filter(is_denied).length;
  const failed = events.filter(
    (event) => tool_event_status(event) === "failed" && !is_denied(event),
  ).length;
  const outcome = outcome_text(message);
  if (outcome === null && failed === 0) return null;

  const calls = [
    `${String(events.length)} tool ${events.length === 1 ? "call" : "calls"}`,
    ...(failed > 0 ? [`${String(failed)} failed`] : []),
    ...(denied > 0 ? [`${String(denied)} denied`] : []),
  ].join(", ");
  return [outcome, events.length > 0 ? calls : null]
    .filter((part) => part !== null)
    .join(" · ");
}
