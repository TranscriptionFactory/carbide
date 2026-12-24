import { listen } from "@tauri-apps/api/event";
import { is_tauri } from "$lib/shared/utils/detect_platform";
import type { UIStore } from "$lib/app";
import {
  handle_chat_mcp_query,
  type AssistantChatService,
  type AssistantKernelService,
  type ChatMcpQueryEvent,
} from "$lib/features/assistant";

function release(unlisten: () => void): void {
  void Promise.resolve(unlisten()).catch(() => {});
}

export function create_assistant_chat_mcp_bridge_reactor(
  chat_service: AssistantChatService,
  ui_store: UIStore,
  assistant_kernel: AssistantKernelService,
): () => void {
  if (!is_tauri) {
    return () => {};
  }

  const unlisteners: (() => void)[] = [];
  const open_queries = new Map<number, AbortController>();
  let cancelled = false;

  function listen_until_cleanup<T>(
    name: string,
    handler: (payload: T) => void,
  ): void {
    void listen<T>(name, (event) => {
      if (!cancelled) handler(event.payload);
    }).then((unlisten) => {
      if (cancelled) release(unlisten);
      else unlisteners.push(unlisten);
    });
  }

  listen_until_cleanup<ChatMcpQueryEvent>("rag://mcp-query", (query) => {
    const controller = new AbortController();
    open_queries.set(query.id, controller);
    void handle_chat_mcp_query(
      chat_service,
      () =>
        assistant_kernel.resolve_provider(
          ui_store.editor_settings.ai_default_provider_id,
        ),
      ui_store.editor_settings,
      query,
      controller.signal,
    ).finally(() => open_queries.delete(query.id));
  });

  // The server sends this when its caller no longer waits for the answer.
  listen_until_cleanup<number>("rag://mcp-query-cancel", (id) => {
    open_queries.get(id)?.abort();
  });

  return () => {
    cancelled = true;
    unlisteners.splice(0).forEach(release);
  };
}
