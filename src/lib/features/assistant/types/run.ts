import type {
  NativeEditOperation,
  NativeProposal,
  RunStopReason,
} from "$lib/generated/bindings";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type { AiMessage, ToolSelector } from "$lib/features/ai";
// An agent turn replays tool calls and tool results, which the text channel's
// AiMessage cannot express — it has no "tool" role.
import type { AgentHistoryMessage } from "$lib/features/assistant/types/agent_history";
import type {
  PermissionOptionSpec,
  ToolCallStatus,
  ToolContent,
  ToolKind,
  ToolLocation,
} from "$lib/features/assistant/types/agent_events";

export type RunId = string;

// The one sentinel the Rust side emits for a cancelled run, on both the
// streaming and the blocking channel (`pipeline::ABORTED_ERROR`). It is a
// cancellation ack, never an error to show anyone.
export const ABORTED_ERROR = "aborted";

export type RunKind = "inline" | "note" | "chat" | "agent" | "background";

export type RunStatus =
  | "starting"
  | "streaming"
  | "awaiting_permission"
  | "stopping"
  | "done"
  | "error"
  | "aborted";

// A run is live until it terminates, and a prompt that waits for the user does
// not end it.
export function is_live_run(status: RunStatus): boolean {
  return (
    status === "starting" ||
    status === "streaming" ||
    status === "awaiting_permission" ||
    status === "stopping"
  );
}

export type ProviderAvailability =
  | { status: "ready"; provider_name: string }
  | { status: "missing"; reason: string };

export type ProviderCheck = { status: "checking" } | ProviderAvailability;

export type AssistantUserError = { message: string; detail: string };

export type RunStats = {
  duration_ms?: number;
  num_turns?: number;
  total_cost_usd?: number;
  // The run exhausted its iteration budget rather than finishing. Not an
  // error: whatever it produced still stands, but the surface says so.
  stopped_at_cap?: boolean;
  // Why an agent ended the turn before the work was finished.
  stop_reason?: RunStopReason | null;
};

export type RunEvent =
  | { type: "session"; provider_session_id: string }
  | { type: "text"; text: string }
  | { type: "reasoning"; text: string }
  | {
      type: "tool_start";
      id: string;
      name: string;
      kind: ToolKind;
      input_summary: string;
      paths: string[];
      mutating: boolean;
      locations: ToolLocation[];
    }
  // input_summary/name are the values refined after the call's first frame,
  // which the streaming API emits with an empty input. Absent on an update that
  // refines neither.
  | {
      type: "tool_update";
      id: string;
      status: ToolCallStatus;
      content: ToolContent[];
      paths: string[];
      input_summary?: string | null;
      name?: string | null;
    }
  // tool_end's paths/mutating restate the union accumulated across the
  // call's updates — proposal production reads the terminal event.
  | {
      type: "tool_end";
      id: string;
      name: string;
      ok: boolean;
      result_summary?: string | null;
      edit_operations?: NativeEditOperation[];
      proposals?: NativeProposal[];
      paths: string[];
      mutating: boolean;
    }
  | {
      type: "permission_request";
      request_id: string;
      tool_call_id?: string | null;
      name: string;
      kind: ToolKind;
      input_summary: string;
      paths: string[];
      mutating: boolean;
      options: PermissionOptionSpec[];
    }
  | {
      type: "permission_resolved";
      request_id: string;
      outcome: string;
      auto: boolean;
    }
  // Raw provider text. The kernel is the only humanization choke point (I1),
  // because it is the only layer that knows which provider produced this.
  | { type: "error"; message: string }
  | { type: "done"; stats?: RunStats };

export type RunRequest =
  | {
      mode: "text";
      system_prompt: string;
      messages: AiMessage[];
      model?: string;
      // A CLI provider that declares no streaming args runs one-shot instead;
      // note_path is that call's working file. Every text channel honours
      // timeout_seconds — the run is killed when it elapses. Left unset, the
      // kernel fills in the user's Execution Timeout.
      note_path?: string;
      timeout_seconds?: number | null;
    }
  | {
      mode: "agent";
      prompt: string;
      toolset: ToolSelector;
      auto_approve: boolean;
      history: AgentHistoryMessage[];
      resume_session_id?: string;
      backend: "acp" | "native";
      // Absent means "the kind's default"; resolved by
      // `unattended_policy.resolve_max_iterations` before it reaches the
      // transport, and clamped again by the backend.
      max_iterations?: number;
      // How long one model call of a native run may give no part of an answer.
      // The kernel fills in the user's Execution Timeout. An ACP agent calls
      // its model itself, so an ACP run has no value here.
      timeout_seconds?: number | null;
    };

export type RunOrigin = {
  note_path?: string;
  session_id?: string;
};

export type RunSpec = {
  kind: RunKind;
  label: string;
  request: RunRequest;
  provider?: AiProviderConfig;
  origin?: RunOrigin;
};

export type RunRecord = {
  id: RunId;
  kind: RunKind;
  label: string;
  status: RunStatus;
  started_at: number;
  provider_id: string | null;
  provider_session_id: string | null;
  origin: RunOrigin;
  error: AssistantUserError | null;
  stats: RunStats | null;
  // The prompts nobody has answered yet. Parallel tool calls can open several.
  open_permissions: string[];
};

export type RunOutcome =
  | { status: "done"; text: string; stats: RunStats | null }
  | { status: "error"; error: AssistantUserError; text: string }
  | { status: "aborted"; text: string };

export type RunHandle = {
  id: RunId;
  stop: () => void;
  outcome: Promise<RunOutcome>;
};

export type RunSink = {
  on_event: (run_id: RunId, event: RunEvent) => void;
  // An aborted run produces no terminal event, so a sink that owns transcript
  // state needs this to close the transcript out. Always fires exactly once,
  // after the last on_event and before the run's awaiter resumes.
  on_end?: (run_id: RunId, outcome: RunOutcome) => void;
};

// C1 contract item (b): start() mints the id, opens the run record, and
// registers the abort controller BEFORE provider resolution, and the returned
// promise settles without awaiting resolution — a run is stoppable from the
// instant it exists. Refusals (no provider, no vault, no blocking target)
// settle through `outcome`, never by rejecting start(). Closes the
// AgentRunner.abort() no-op window W0 recorded as Open Item #2.
export type RunStarter = {
  start: (spec: RunSpec, sink?: RunSink) => Promise<RunHandle>;
};
