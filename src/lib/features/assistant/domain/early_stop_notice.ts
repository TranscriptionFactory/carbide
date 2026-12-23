import type { RunStopReason } from "$lib/generated/bindings";
import type { RunStats } from "$lib/features/assistant/types/run";

const GO_ON = 'The task may not be complete. Send "continue" to go on.';

const STOP_NOTICES: Record<RunStopReason, string> = {
  max_tokens: `The agent reached its output limit and stopped. ${GO_ON}`,
  max_turn_requests: `The agent reached its limit of steps and stopped. ${GO_ON}`,
  refusal:
    "The agent refused to continue. It does not keep your last message, so later replies can miss it.",
};

export function early_stop_notice(stats: RunStats): string | null {
  if (stats.stop_reason) return STOP_NOTICES[stats.stop_reason];
  if (!stats.stopped_at_cap) return null;
  const steps = stats.num_turns
    ? `${String(stats.num_turns)} steps`
    : "the step limit";
  return `Stopped after ${steps}. ${GO_ON}`;
}
