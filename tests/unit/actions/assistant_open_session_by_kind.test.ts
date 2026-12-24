// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  AssistantRunStore,
  register_assistant_actions,
  type AssistantSession,
} from "$lib/features/assistant";
import { TabStore } from "$lib/features/tab/state/tab_store.svelte";
import { create_assistant_run_harness } from "../helpers/assistant_run_harness";
import { stub_unattended_runs } from "../helpers/assistant_fixtures";
import { make_session } from "../helpers/assistant_session_fixtures";

vi.mock("svelte-sonner", () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
    info: vi.fn(),
    warning: vi.fn(),
    loading: vi.fn(),
    dismiss: vi.fn(),
  },
}));

function create_harness(stored: AssistantSession) {
  const h = create_assistant_run_harness();
  const tab = new TabStore();
  h.sessions.hydrate_summaries([stored], "vault-a");
  h.session_service.load_session.mockResolvedValue(stored as never);
  register_assistant_actions({
    registry: h.registry,
    stores: { ...h.stores, tab } as never,
    services: { note: { keep_unsaved_open_note: vi.fn() } } as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
    assistant_kernel: h.kernel,
    assistant_runs: new AssistantRunStore(),
    assistant_sessions: h.sessions,
    session_service: h.session_service as never,
    assistant_proposals: h.proposals,
    proposal_apply: {} as never,
    proposal_revert: {} as never,
    chat_store: h.chat,
    active_document_path: () => null,
    unattended_runs: stub_unattended_runs(),
  });
  h.ui.hide_view("assistant");
  const open = (action_id: string) => h.registry.execute(action_id, stored.id);
  return { ...h, tab, open };
}

const is_panel_shown = ({ ui }: ReturnType<typeof create_harness>) =>
  ui.is_view_visible("assistant");

describe("opening a session", () => {
  it("shows a chat in the panel, where the user can answer", async () => {
    const h = create_harness(make_session({ id: "s-chat", kind: "chat" }));

    await h.open(ACTION_IDS.assistant_open_session);

    expect(h.chat.active_id).toBe("s-chat");
    expect(is_panel_shown(h)).toBe(true);
    expect(h.tab.tabs).toEqual([]);
  });

  it.each(["inline", "note"] as const)(
    "shows a %s session as a transcript tab",
    async (kind) => {
      const h = create_harness(make_session({ id: "s-other", kind }));

      await h.open(ACTION_IDS.assistant_open_session);

      expect(h.tab.tabs).toMatchObject([
        { kind: "assistant_session", session_id: "s-other" },
      ]);
      expect(h.chat.active_id).toBeNull();
      expect(is_panel_shown(h)).toBe(false);
    },
  );

  it("ends from the history list too, for each kind", async () => {
    const inline = create_harness(make_session({ id: "s-i", kind: "inline" }));
    await inline.open(ACTION_IDS.rag_switch_session);
    expect(inline.tab.tabs).toHaveLength(1);

    const chat = create_harness(make_session({ id: "s-c", kind: "chat" }));
    await chat.open(ACTION_IDS.rag_switch_session);
    expect(chat.chat.active_id).toBe("s-c");
    expect(chat.tab.tabs).toEqual([]);
  });

  it("leaves the panel as it is when the chat cannot be loaded", async () => {
    const h = create_harness(make_session({ id: "s-chat", kind: "chat" }));
    h.session_service.load_session.mockResolvedValue(null);

    await h.open(ACTION_IDS.assistant_open_session);

    expect(h.chat.active_id).toBeNull();
    expect(is_panel_shown(h)).toBe(false);
  });
});
