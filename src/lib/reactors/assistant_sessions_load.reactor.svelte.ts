import type { VaultStore } from "$lib/features/vault";
import type {
  AssistantChatStore,
  AssistantKernelService,
  AssistantSessionService,
  AssistantSessionStore,
} from "$lib/features/assistant";
import {
  load_assistant_sessions,
  stop_vault_turns,
} from "$lib/features/assistant";
import type { UIStore } from "$lib/app/orchestration/ui_store.svelte";

export function create_assistant_sessions_load_reactor(
  sessions: AssistantSessionStore,
  chat_store: AssistantChatStore,
  session_service: AssistantSessionService,
  vault_store: VaultStore,
  ui_store: UIStore,
  runs: Pick<AssistantKernelService, "stop_all">,
): () => void {
  let loaded_vault_id: string | null = null;

  return $effect.root(() => {
    $effect(() => {
      const vault_id = vault_store.active_vault_id;
      if (vault_id === loaded_vault_id) return;
      if (loaded_vault_id) {
        stop_vault_turns(
          runs,
          chat_store,
          sessions,
          session_service,
          loaded_vault_id,
        );
      }
      loaded_vault_id = vault_id;
      if (!vault_id) {
        chat_store.move_waiting_text_to_drafts();
        sessions.hydrate_summaries([]);
        chat_store.reset_view_state();
        return;
      }
      void load_assistant_sessions(
        sessions,
        chat_store,
        session_service,
        vault_id,
        () => vault_store.active_vault_id === vault_id,
        ui_store.editor_settings.assistant_session_retention_days,
      );
    });
  });
}
