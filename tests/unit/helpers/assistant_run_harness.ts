import { UNCHANGED_LINKS } from "./test_agent_proposals";
import { vi } from "vitest";
import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  AssistantChatService,
  AssistantChatStore,
  AssistantKernelService,
  AssistantProposalStore,
  AssistantRunStore,
  AssistantSessionStore,
  DocumentEditService,
  register_assistant_edit_actions,
  register_chat_actions,
} from "$lib/features/assistant";
import type {
  AssistantSession,
  AssistantTransportPort,
  RunEvent,
  TransportRequest,
} from "$lib/features/assistant";
import type { AgentCheckpointOutcome } from "$lib/features/assistant/application/agent_runner";
import { UIStore } from "$lib/app/orchestration/ui_store.svelte";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import { AsyncQueue } from "$lib/shared/utils/async_queue";
import { BUILTIN_PROVIDER_PRESETS } from "$lib/shared/types/ai_provider_config";
import { vault_store_for } from "./test_fixtures";

export type RunChannel = {
  request: TransportRequest;
  emit: (...events: RunEvent[]) => Promise<void>;
};

export async function settle(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

// The real kernel, stores and actions over a scripted transport. A fake run
// starter hides the abort path and the run records, which is where the owner of
// a run is decided.
export function create_assistant_run_harness(
  options: {
    retrieval_gate?: Promise<void>;
    transport?: AssistantTransportPort;
    // Holds every provider probe, which only the "auto" provider runs.
    probe_gate?: Promise<void>;
    probe_status?: "present" | "missing";
    services?: Record<string, unknown>;
    permissions?: Record<string, unknown>;
  } = {},
) {
  const registry = new ActionRegistry();
  const sessions = new AssistantSessionStore();
  sessions.hydrate_summaries([], "vault-a");
  const chat = new AssistantChatStore(sessions);
  const proposals = new AssistantProposalStore();
  const runs = new AssistantRunStore();
  const vault = vault_store_for("vault-a");
  const ui = new UIStore();
  ui.editor_settings.ai_enabled = true;
  ui.editor_settings.ai_providers = BUILTIN_PROVIDER_PRESETS;
  ui.editor_settings.ai_default_provider_id = options.probe_gate
    ? "auto"
    : "claude";
  const stores = {
    ui,
    op: new OpStore(),
    vault,
    editor: { open_note: null as unknown },
    tab: { conflicted_note_paths: new Map() } as unknown,
    git: { pull_in_progress: null as "merge" | "rebase" | null },
  };

  const channels: RunChannel[] = [];
  const kernel = new AssistantKernelService({
    transport: options.transport ?? {
      stream(request) {
        const queue = new AsyncQueue<RunEvent>();
        request.signal?.addEventListener("abort", () => {
          queue.end();
        });
        channels.push({
          request,
          emit: async (...events) => {
            for (const event of events) queue.push(event);
            await settle();
          },
        });
        return queue;
      },
    },
    probe: {
      detect_status: async () => {
        await options.probe_gate;
        return options.probe_status ?? "present";
      },
    },
    run_store: runs,
    vault_path: () => (vault.vault ? String(vault.vault.path) : null),
    providers: () => ui.editor_settings.ai_providers,
    default_provider_id: () => ui.editor_settings.ai_default_provider_id,
    execution_timeout_seconds: () => 300,
  });

  const chat_service = new AssistantChatService(
    {
      retrieve: async () => {
        await options.retrieval_gate;
        return {
          status: "hits",
          pinned: [],
          retrieved: [
            {
              id: "n",
              note_path: "n.md",
              title: "n",
              markdown: "some note text",
              sections: [],
              matched_lines: [],
              score: 1,
              source_tag: "fts",
            },
          ],
        };
      },
      check_readiness: () => Promise.resolve({ state: "ready" }),
    } as never,
    { list_memory_paths: () => Promise.resolve([]) },
    kernel,
    () => vault.active_vault_id,
  );

  const save_session = vi.fn((_vault_id: string, _session: AssistantSession) =>
    Promise.resolve(),
  );
  const session_service = {
    save_session,
    delete_session: vi.fn(() => Promise.resolve()),
    load_session: vi.fn(
      (): Promise<AssistantSession | null> => Promise.resolve(null),
    ),
    list_sessions: vi.fn(() => Promise.resolve([])),
    generate_title: vi.fn(() => Promise.resolve(null)),
  };

  const create_checkpoint = vi.fn(
    (): Promise<AgentCheckpointOutcome> =>
      Promise.resolve({ status: "no_repo" }),
  );
  const set_auto_approve = vi.fn((_session_id: string, _enabled: boolean) =>
    Promise.resolve(true),
  );
  const common = {
    registry,
    stores: stores as never,
    services: { git: { create_checkpoint }, ...options.services } as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
    chat_store: chat,
    assistant_proposals: proposals,
    assistant_kernel: kernel,
    documents: { read_document: () => null, stage_document: () => false },
  };
  register_chat_actions({
    note_links: UNCHANGED_LINKS,
    ...common,
    assistant_sessions: sessions,
    chat_service,
    session_service: session_service as never,
    permissions: { set_auto_approve, ...options.permissions } as never,
  });
  register_assistant_edit_actions({
    ...common,
    document_edit: new DocumentEditService(kernel),
    session_service: session_service as never,
    active_document_path: () => null,
  });

  function channel(index: number): RunChannel {
    const found = channels[index];
    if (!found) throw new Error(`run ${String(index)} never reached transport`);
    return found;
  }

  function other_chat(title = "other"): string {
    const session = sessions.create({
      kind: "chat",
      title,
      provider_id: "claude",
    });
    sessions.append_message(session.id, {
      id: `${session.id}-u`,
      role: "user",
      content: "hi",
      citations: [],
    });
    return session.id;
  }

  return {
    registry,
    sessions,
    chat,
    proposals,
    runs,
    vault,
    ui,
    stores,
    kernel,
    chat_service,
    channels,
    channel,
    session_service,
    save_session,
    create_checkpoint,
    set_auto_approve,
    other_chat,
    open_note(path: string, markdown: string) {
      stores.editor.open_note = {
        meta: { id: path, path, title: path, name: path },
        markdown,
      };
    },
    // Resolves once the turn is under way; `ended` resolves with the turn.
    async start_turn(prompt: string, mode: "ask" | "agent" | "edit" = "ask") {
      if (mode !== "edit") chat.set_mode(mode);
      const ended = registry.execute(
        mode === "edit"
          ? ACTION_IDS.assistant_edit_open_tab
          : ACTION_IDS.rag_ask,
        prompt,
      );
      await settle();
      return { ended, session_id: chat.active_id ?? "" };
    },
    transcript(session_id: string): string[] {
      return (sessions.get(session_id)?.messages ?? []).map(
        (message) => `${message.role}:${message.content}`,
      );
    },
    saves(): { vault_id: string; id: string; transcript: string[] }[] {
      return save_session.mock.calls.map(([vault_id, session]) => ({
        vault_id,
        id: session.id,
        transcript: session.messages.map((m) => `${m.role}:${m.content}`),
      }));
    },
  };
}
