import type { RunEvent } from "$lib/features/assistant/types/run";

// A cancelled agent can finish a write, or start one, before the backend
// confirms the end. The turn needs the record to roll it back or propose it.
export function outlives_stop(event: RunEvent): boolean {
  return event.type === "tool_start" || event.type === "tool_end";
}
