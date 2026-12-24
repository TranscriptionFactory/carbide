import { tick } from "svelte";
import { vi } from "vitest";
import ChatPanel from "$lib/features/assistant/ui/chat_panel.svelte";
import {
  AssistantChatStore,
  AssistantProposalStore,
  AssistantRunStore,
  AssistantSessionStore,
} from "$lib/features/assistant";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import type { AppContext } from "$lib/app/di/create_app_context";
import { flushSync } from "./svelte_client_runtime";
import { render_with_app_context } from "./render_with_app_context";

const CLAUDE = {
  id: "claude",
  name: "Claude Code",
  transport: { kind: "cli", command: "claude", args: [] },
};

export function create_chat() {
  const sessions = new AssistantSessionStore();
  sessions.hydrate_summaries([], "vault-a");
  return new AssistantChatStore(sessions);
}

// The panel over the real chat store: a draft, a turn and the open chat change
// the way the app changes them.
export function render_chat_panel(
  chat: AssistantChatStore = create_chat(),
  settings: Record<string, unknown> = {},
  proposals: AssistantProposalStore = new AssistantProposalStore(),
  options: {
    vault_id?: string;
    folder_paths?: string[];
    read_text?: (vault_id: string, id: string) => Promise<string | null>;
  } = {},
) {
  const execute = vi.fn((..._args: unknown[]) => Promise.resolve());
  const save_session = vi.fn();
  const op = new OpStore();
  const runs = new AssistantRunStore();
  const rendered = render_with_app_context(ChatPanel, {
    app_context: {
      stores: {
        op,
        assistant_chat: chat,
        assistant_sessions: chat.store,
        assistant_runs: runs,
        assistant_proposals: proposals,
        editor: { open_note: null },
        vault: {
          vault: { id: options.vault_id ?? "vault-a", path: "/vault/root" },
        },
        tab: { active_tab: null, tabs: [] },
        notes: { folder_paths: options.folder_paths ?? [] },
        tag: { promoted_tags: [] },
        bases: { saved_views: [] },
        ui: {
          editor_settings: {
            ai_enabled: true,
            ai_providers: [CLAUDE],
            ai_default_provider_id: "claude",
            ai_question_recipes: [],
            ...settings,
          },
        },
      },
      services: {
        document: { get_document_edit_target: () => null },
        search: { suggest_wiki_links: () => Promise.resolve({ results: [] }) },
        assistant_sessions: {
          save_session,
          read_text: options.read_text ?? (() => Promise.resolve(null)),
        },
      },
      action_registry: { execute },
    } as unknown as Partial<AppContext>,
    props: {} as never,
  });

  const find = (testid: string) =>
    rendered.target.querySelector<HTMLElement>(`[data-testid="${testid}"]`);

  return {
    chat,
    execute,
    op,
    runs,
    save_session,
    target: rendered.target,
    cleanup: () => {
      rendered.cleanup();
    },
    find,
    get(testid: string): HTMLElement {
      const element = find(testid);
      if (!element) throw new Error(`${testid} is not rendered`);
      return element;
    },
    composer(): HTMLTextAreaElement {
      const element = rendered.target.querySelector("textarea");
      if (!element) throw new Error("no composer");
      return element;
    },
    type(text: string) {
      const element = this.composer();
      element.value = text;
      element.dispatchEvent(new Event("input", { bubbles: true }));
      flushSync();
    },
  };
}

export function stub_match_media() {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  window.matchMedia = ((query: string) => ({
    matches: false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

export async function settle_panel() {
  flushSync();
  await tick();
  await tick();
  flushSync();
}

export function permission_event(
  request_id: string,
  overrides: Record<string, unknown> = {},
) {
  return {
    id: `call-${request_id}`,
    name: "bash",
    kind: "execute" as const,
    input_summary: "ls",
    permission: {
      request_id,
      options: [
        {
          option_id: "once",
          label: "Allow",
          kind: "allow_once" as const,
        },
        {
          option_id: "no",
          label: "Deny",
          kind: "reject_once" as const,
        },
      ],
    },
    ...overrides,
  };
}
