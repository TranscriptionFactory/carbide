import { listen } from "@tauri-apps/api/event";
import { commands } from "$lib/generated/bindings";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";
import { AsyncQueue } from "$lib/shared/utils/async_queue";
import {
  agent_capability,
  provider_supports_streaming,
  type AiExecutionResult,
  type AiMessage,
  type AiStreamChunk,
} from "$lib/features/ai";
import { outlives_stop } from "$lib/features/assistant/domain/stopped_run_event";
import type { AgentEvent } from "$lib/features/assistant/types/agent_events";
import type {
  AssistantPermissionPort,
  AssistantTransportPort,
  TransportRequest,
} from "$lib/features/assistant/ports";
import {
  ABORTED_ERROR,
  type RunEvent,
  type RunRequest,
} from "$lib/features/assistant/types/run";

type TextRequest = Extract<RunRequest, { mode: "text" }>;
type AgentRequest = Extract<RunRequest, { mode: "agent" }>;

type ChannelDescriptor<Request extends RunRequest, Payload> = {
  channel: (request_id: string) => string;
  start_command: string;
  abort_command: string;
  start_args: (
    request_id: string,
    input: TransportRequest,
    request: Request,
  ) => Record<string, unknown>;
  to_run_event: (payload: Payload) => RunEvent;
};

const text_stream_channel: ChannelDescriptor<TextRequest, AiStreamChunk> = {
  channel: (request_id) => `ai:chunk:${request_id}`,
  start_command: "ai_stream_start",
  abort_command: "ai_stream_abort",
  start_args: (request_id, input, request) => ({
    requestId: request_id,
    providerConfig: input.provider_config,
    systemPrompt: request.system_prompt,
    messages: request.messages,
    model: request.model ?? null,
    vaultPath: input.vault_path,
    timeoutSeconds: request.timeout_seconds ?? null,
  }),
  to_run_event: (chunk) => {
    switch (chunk.type) {
      case "text":
        return { type: "text", text: chunk.text };
      case "reasoning":
        return { type: "reasoning", text: chunk.text };
      case "error":
        return { type: "error", message: chunk.error };
      case "done":
        return { type: "done" };
    }
  },
};

const agent_turn_channel: ChannelDescriptor<AgentRequest, AgentEvent> = {
  channel: (request_id) => `agent-run-event:${request_id}`,
  start_command: "agent_run_start",
  abort_command: "agent_run_abort",
  start_args: (request_id, input, request) => ({
    requestId: request_id,
    spec: {
      provider_config: input.provider_config,
      prompt: request.prompt,
      vault_path: input.vault_path,
      toolset: request.toolset,
      auto_approve: request.auto_approve,
      history: request.history,
      resume_session_id: request.resume_session_id ?? null,
      backend: request.backend,
      max_iterations: request.max_iterations ?? null,
      timeout_seconds: request.timeout_seconds ?? null,
      unattended: input.unattended,
      acp_agent: agent_capability(input.provider_config)?.acp ?? null,
    },
  }),
  to_run_event: (event) => {
    switch (event.type) {
      case "init":
        return { type: "session", provider_session_id: event.session_id };
      case "text":
        return { type: "text", text: event.delta };
      case "reasoning":
        return { type: "reasoning", text: event.delta };
      case "tool_start":
        return {
          type: "tool_start",
          id: event.id,
          name: event.name,
          kind: event.kind,
          input_summary: event.input_summary,
          paths: event.paths,
          mutating: event.mutating,
          locations: event.locations,
        };
      case "tool_update":
        return event;
      case "tool_end":
        return {
          type: "tool_end",
          id: event.id,
          name: event.name,
          ok: event.ok,
          result_summary: event.result_summary ?? null,
          ...(event.proposals?.length ? { proposals: event.proposals } : {}),
          ...(event.edit_operations?.length
            ? { edit_operations: event.edit_operations }
            : {}),
          paths: event.paths,
          mutating: event.mutating,
        };
      case "permission_request":
        return {
          type: "permission_request",
          request_id: event.request_id,
          tool_call_id: event.tool_call_id ?? null,
          name: event.name,
          kind: event.kind,
          input_summary: event.input_summary,
          paths: event.paths,
          mutating: event.mutating,
          options: event.options,
        };
      case "permission_resolved":
        return event;
      case "error":
        return { type: "error", message: event.message };
      case "done":
        return { type: "done", stats: event.stats };
    }
  },
};

// Longer than the 10 s the backend gives a cancelled ACP agent before it kills
// the process, so this ends only a run whose end event is lost.
const ABORT_END_TIMEOUT_MS = 15_000;

function drive<Request extends RunRequest, Payload>(
  descriptor: ChannelDescriptor<Request, Payload>,
  input: TransportRequest,
  request: Request,
): AsyncIterable<RunEvent> {
  const request_id = crypto.randomUUID();
  const queue = new AsyncQueue<RunEvent>();
  const signal = input.signal;

  let abort_timer: ReturnType<typeof setTimeout> | undefined;

  void (async () => {
    const unlisten = await listen<Payload>(
      descriptor.channel(request_id),
      (event) => {
        const run_event = descriptor.to_run_event(event.payload);
        // The run is over only when the backend says so: until then a
        // cancelled agent can still write, and the caller must not settle.
        if (!signal?.aborted || outlives_stop(run_event)) queue.push(run_event);
        if (run_event.type === "done" || run_event.type === "error") {
          teardown();
        }
      },
    );

    const teardown = () => {
      clearTimeout(abort_timer);
      unlisten();
      signal?.removeEventListener("abort", on_abort);
      queue.end();
    };

    const send_abort = () => {
      void tauri_invoke(descriptor.abort_command, { requestId: request_id });
    };

    const on_abort = () => {
      send_abort();
      abort_timer = setTimeout(teardown, ABORT_END_TIMEOUT_MS);
    };

    if (signal?.aborted) {
      send_abort();
      teardown();
      return;
    }
    signal?.addEventListener("abort", on_abort);

    try {
      await tauri_invoke(
        descriptor.start_command,
        descriptor.start_args(request_id, input, request),
      );
      // An abort sent before the backend registered the run reached nothing.
      if (signal?.aborted) send_abort();
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      queue.push({ type: "error", message });
      teardown();
    }
  })();

  return queue;
}

const NO_OUTPUT = "The provider exited without producing output.";

function message_text(message: AiMessage): string {
  if (typeof message.content === "string") return message.content;
  return message.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

const SPEAKER: Record<AiMessage["role"], string> = {
  system: "System",
  user: "User",
  assistant: "Assistant",
};

// Matches `build_prompt_text` in `stream.rs`, the same prompt for a CLI that
// streams.
function blocking_prompt(request: TextRequest): string {
  const is_conversation = request.messages.length > 1;
  const turns = request.messages.map((message) => {
    const text = message_text(message);
    return is_conversation ? `${SPEAKER[message.role]}: ${text}` : text;
  });
  return [request.system_prompt, ...turns]
    .filter((part) => part.trim() !== "")
    .join("\n\n");
}

// A blocking CLI writes its answer to a file rather than streaming, but it is
// still cancellable: the request id it started under kills its child process.
// `ai_execute_abort` is a no-op on unknown or finished ids, so Stop may fire
// without tracking whether the run is still live.
function drive_blocking(
  input: TransportRequest,
  request: TextRequest,
): AsyncIterable<RunEvent> {
  const request_id = crypto.randomUUID();
  const queue = new AsyncQueue<RunEvent>();
  const signal = input.signal;
  const on_abort = () => {
    void tauri_invoke("ai_execute_abort", { requestId: request_id });
  };

  void (async () => {
    if (signal?.aborted) {
      queue.end();
      return;
    }
    signal?.addEventListener("abort", on_abort);

    try {
      const result = await tauri_invoke<AiExecutionResult>("ai_execute_cli", {
        providerConfig: input.provider_config,
        vaultPath: input.vault_path,
        notePath: request.note_path ?? "",
        prompt: blocking_prompt(request),
        timeoutSeconds: request.timeout_seconds ?? null,
        requestId: request_id,
      });
      if (result.success) {
        if (result.output) queue.push({ type: "text", text: result.output });
        queue.push({ type: "done" });
      } else if (result.error !== ABORTED_ERROR) {
        queue.push({ type: "error", message: result.error ?? NO_OUTPUT });
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      queue.push({ type: "error", message });
    } finally {
      signal?.removeEventListener("abort", on_abort);
      queue.end();
    }
  })();

  return queue;
}

// A cancelled response (synthetic Deny with no reject option on offer) is
// wired as an empty option_id; the session actor answers the agent with the
// protocol-level Cancelled outcome for that case.
export function create_assistant_permission_tauri_adapter(): AssistantPermissionPort {
  return {
    async respond(request_id, response) {
      await tauri_invoke("agent_permission_decide", {
        requestId: request_id,
        optionId: "option_id" in response ? response.option_id : "",
        optionKind:
          response.kind === "cancelled" ? "reject_once" : response.kind,
      });
    },

    async set_auto_approve(session_id, enabled) {
      const result = await commands.agentRunSetAutoApprove(session_id, enabled);
      if (result.status === "error") throw new Error(result.error);
      return result.data;
    },

    async grants() {
      const result = await commands.agentPermissionGrants();
      if (result.status === "error") throw new Error(result.error);
      return result.data;
    },

    async revoke(id) {
      const result = await commands.agentPermissionRevoke(id);
      if (result.status === "error") throw new Error(result.error);
    },
  };
}

export function create_assistant_transport_tauri_adapter(): AssistantTransportPort {
  return {
    stream(input: TransportRequest): AsyncIterable<RunEvent> {
      const request = input.request;
      if (request.mode === "agent") {
        return drive(agent_turn_channel, input, request);
      }
      return provider_supports_streaming(input.provider_config)
        ? drive(text_stream_channel, input, request)
        : drive_blocking(input, request);
    },
  };
}
