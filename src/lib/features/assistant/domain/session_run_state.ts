import { is_live_run, type RunRecord } from "$lib/features/assistant/types/run";

export type SessionRunState = "needs_you" | "working" | "stopped" | "failed";

function run_state(run: RunRecord): SessionRunState | null {
  if (run.status === "awaiting_permission") return "needs_you";
  if (is_live_run(run.status)) return "working";
  if (run.status === "aborted") return "stopped";
  return run.status === "error" ? "failed" : null;
}

// The state of the last run of each session. A finished run needs no sign.
export function session_run_states(
  runs_by_start: RunRecord[],
): Map<string, SessionRunState> {
  const states = new Map<string, SessionRunState>();
  for (const run of runs_by_start) {
    const { session_id } = run.origin;
    if (session_id === undefined) continue;
    const state = run_state(run);
    if (state) states.set(session_id, state);
    else states.delete(session_id);
  }
  return states;
}
