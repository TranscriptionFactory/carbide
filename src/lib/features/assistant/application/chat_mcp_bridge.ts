import { create_logger } from "$lib/shared/utils/logger";
import { tauri_invoke } from "$lib/shared/adapters/tauri_invoke";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import type { EditorSettings } from "$lib/shared/types/editor_settings";
import type {
  AssistantContextStats,
  AssistantScope,
} from "$lib/features/assistant/types/session";
import type { RunHandle } from "$lib/features/assistant/types/run";
import type { AssistantChatStreamEvent } from "$lib/features/assistant/types/chat_stream";
import type { AssistantChatService } from "$lib/features/assistant/application/assistant_chat_service";
import { build_chat_query_input } from "$lib/features/assistant/application/chat_query_input";
import { keyword_only_notice } from "$lib/features/assistant/domain/keyword_only_causes";
import { dropped_mentions_notice } from "$lib/features/assistant/domain/dropped_mentions_notice";

const log = create_logger("chat_mcp_bridge");

const AI_DISABLED_ERROR = "AI Assistant is disabled in settings";
const INCOMPLETE_ANSWER_ERROR =
  "The run stopped before the answer was complete. A user stopped it, or the open vault changed.";

export type ChatMcpCitation = {
  index: number;
  note_path: string;
  title: string;
};

export type ChatQueryResponse = {
  answer: string;
  citations: ChatMcpCitation[];
  error: string | null;
};

// The chat shows these lines below an answer. An MCP client gets only the text.
function with_search_notices(
  answer: string,
  stats: AssistantContextStats | null,
): string {
  if (answer === "" || !stats) return answer;
  const { dropped_mentions = [], keyword_only } = stats;
  return [
    answer,
    ...(dropped_mentions.length > 0
      ? [dropped_mentions_notice(dropped_mentions)]
      : []),
    ...(keyword_only ? [keyword_only_notice(keyword_only)] : []),
  ].join("\n\n");
}

export async function collect_chat_query_response(
  events: AsyncIterable<AssistantChatStreamEvent>,
): Promise<ChatQueryResponse> {
  let answer = "";
  const citations: ChatMcpCitation[] = [];
  let error: string | null = null;
  let is_complete = false;
  let stats: AssistantContextStats | null = null;

  for await (const event of events) {
    if (event.type === "text") {
      answer += event.text;
    } else if (event.type === "citation") {
      citations.push(event.citation);
    } else if (event.type === "sources") {
      stats = event.stats;
    } else if (event.type === "error") {
      error = event.error;
    } else if (event.type === "done") {
      is_complete = true;
    }
  }
  if (!is_complete) error ??= INCOMPLETE_ANSWER_ERROR;

  return { answer: with_search_notices(answer, stats), citations, error };
}

export type ChatMcpQueryEvent = {
  id: number;
  question: string;
  folder: string | null;
  tag: string | null;
};

function stop_on_abort(handle: RunHandle, signal?: AbortSignal): void {
  if (signal?.aborted) handle.stop();
  else signal?.addEventListener("abort", handle.stop, { once: true });
}

// I3: the resolver is injected rather than the provider, so the MCP path gets
// the same availability-probed answer as every other surface. The reactor used
// to hold a private copy of the rule and could answer with an uninstalled CLI.
//
// The gates run in the in-app order — disabled before provider — so a disabled
// assistant never pays for a CLI availability probe it will not use.
export async function answer_chat_mcp_query(
  chat_service: AssistantChatService,
  resolve_provider: () => Promise<AiProviderConfig | null>,
  settings: EditorSettings,
  event: ChatMcpQueryEvent,
  signal?: AbortSignal,
): Promise<ChatQueryResponse> {
  if (!settings.ai_enabled) {
    return { answer: "", citations: [], error: AI_DISABLED_ERROR };
  }

  const provider = await resolve_provider();
  if (!provider) {
    return { answer: "", citations: [], error: "No AI provider configured" };
  }

  if (signal?.aborted) {
    return { answer: "", citations: [], error: INCOMPLETE_ANSWER_ERROR };
  }

  const scope: AssistantScope = {};
  if (event.folder) scope.folders = [event.folder];
  if (event.tag) scope.tags = [event.tag];

  try {
    return await collect_chat_query_response(
      chat_service.query(
        build_chat_query_input({
          question: event.question,
          provider_config: provider,
          settings,
          scope,
          on_run_started: (handle) => {
            stop_on_abort(handle, signal);
          },
        }),
      ),
    );
  } catch (error) {
    return { answer: "", citations: [], error: String(error) };
  }
}

export async function handle_chat_mcp_query(
  chat_service: AssistantChatService,
  resolve_provider: () => Promise<AiProviderConfig | null>,
  settings: EditorSettings,
  event: ChatMcpQueryEvent,
  signal: AbortSignal,
): Promise<void> {
  const response = await answer_chat_mcp_query(
    chat_service,
    resolve_provider,
    settings,
    event,
    signal,
  );
  if (signal.aborted) return;
  try {
    await tauri_invoke("rag_query_respond", { id: event.id, response });
  } catch (error) {
    log.error("Failed to return MCP RAG response", { error });
  }
}
