import { UNCHANGED_LINKS } from "../helpers/test_agent_proposals";
import { beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.hoisted(() => ({
  error: vi.fn(),
  info: vi.fn(),
  success: vi.fn(),
}));
vi.mock("$lib/shared/ui/toast", () => ({ toast }));

import { ActionRegistry } from "$lib/app/action_registry/action_registry";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { register_chat_actions } from "$lib/features/assistant";
import { create_assistant_run_harness } from "../helpers/assistant_run_harness";

const PERMISSION = { option_id: "once", kind: "allow_once" };

function with_permissions(permissions: Record<string, unknown>) {
  const h = create_assistant_run_harness();
  const registry = new ActionRegistry();
  register_chat_actions({
    note_links: UNCHANGED_LINKS,
    registry,
    stores: h.stores as never,
    services: {} as never,
    default_mount_config: {
      reset_app_state: true,
      bootstrap_default_vault_path: null,
    },
    chat_store: h.chat,
    assistant_sessions: h.sessions,
    chat_service: h.chat_service,
    session_service: h.session_service as never,
    assistant_kernel: h.kernel,
    permissions: permissions as never,
    assistant_proposals: h.proposals,
    documents: { read_document: () => null, stage_document: () => false },
  });
  return { ...h, registry };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("assistant.permission_respond", () => {
  it("reports an answer that could not be sent", async () => {
    const h = with_permissions({
      respond: () => Promise.reject(new Error("gone")),
    });
    const on_failed = vi.fn();

    await h.registry.execute(
      ACTION_IDS.assistant_permission_respond,
      "perm-1",
      PERMISSION,
      on_failed,
    );

    expect(on_failed).toHaveBeenCalledTimes(1);
  });

  it("reports nothing when the answer is sent", async () => {
    const h = with_permissions({ respond: () => Promise.resolve() });
    const on_failed = vi.fn();

    await h.registry.execute(
      ACTION_IDS.assistant_permission_respond,
      "perm-1",
      PERMISSION,
      on_failed,
    );

    expect(on_failed).not.toHaveBeenCalled();
  });
});

describe("assistant.set_auto_approve from a prompt", () => {
  it.each([
    ["the call fails", "live", () => Promise.reject(new Error("gone")), 1],
    ["no live run was reached", "live", () => Promise.resolve(false), 1],
    ["the chat has no agent session", null, () => Promise.resolve(true), 1],
    ["the run took it", "live", () => Promise.resolve(true), 0],
  ])("when %s", async (_name, agent_session_id, set_auto_approve, failures) => {
    const h = with_permissions({ set_auto_approve });
    h.chat.add_user_message("q");
    if (agent_session_id) {
      h.sessions.patch_session(h.chat.active_id ?? "", { agent_session_id });
    }
    const on_failed = vi.fn();

    await h.registry.execute(
      ACTION_IDS.assistant_set_auto_approve,
      true,
      on_failed,
    );

    expect(on_failed).toHaveBeenCalledTimes(failures);
  });
});

describe("rag.edit_message", () => {
  it("gives the question to the composer and keeps the turn", async () => {
    const h = create_assistant_run_harness();
    const asked = h.chat.add_user_message("waht is it?");
    h.chat.add_assistant_message("an answer", []);

    await h.registry.execute(ACTION_IDS.rag_edit_message, asked.id);

    expect(h.chat.composer_restore).toBe("waht is it?");
    expect(h.transcript(h.chat.active_id ?? "")).toEqual([
      "user:waht is it?",
      "assistant:an answer",
    ]);
  });

  it("ignores a reply", async () => {
    const h = create_assistant_run_harness();
    h.chat.add_user_message("q");
    const reply = h.chat.add_assistant_message("an answer", []);

    await h.registry.execute(ACTION_IDS.rag_edit_message, reply.id);

    expect(h.chat.composer_restore).toBeNull();
  });
});

describe("rag.check_provider", () => {
  it("records the provider that will answer", async () => {
    const h = create_assistant_run_harness();

    await h.registry.execute(ACTION_IDS.rag_check_provider);

    expect(h.chat.provider_check).toEqual({
      status: "ready",
      provider_name: "Claude Code",
    });
  });

  it("probes a provider that is selected by name", async () => {
    const h = create_assistant_run_harness({ probe_status: "missing" });

    await h.registry.execute(ACTION_IDS.rag_check_provider);

    expect(h.chat.provider_check).toEqual({
      status: "missing",
      reason:
        "Claude Code is not installed. Install it, or choose another provider.",
    });
  });

  it("says that no provider is set up", async () => {
    const h = create_assistant_run_harness();
    h.ui.editor_settings.ai_providers = [];

    await h.registry.execute(ACTION_IDS.rag_check_provider);

    expect(h.chat.provider_check).toMatchObject({
      status: "missing",
      reason: "No AI providers configured. Add one in Settings › AI.",
    });
  });

  it("drops a slow check that a newer one passed", async () => {
    let release = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const h = create_assistant_run_harness({ probe_gate: gate });
    const slow = h.registry.execute(ACTION_IDS.rag_check_provider);
    h.ui.editor_settings.ai_providers = [];
    await h.registry.execute(ACTION_IDS.rag_check_provider);

    release();
    await slow;

    expect(h.chat.provider_check?.status).toBe("missing");
  });
});

describe("rag.ask with no provider", () => {
  it("says what is missing, and gives the question back", async () => {
    const h = create_assistant_run_harness({ probe_status: "missing" });
    h.ui.editor_settings.ai_default_provider_id = "auto";

    await h.registry.execute(ACTION_IDS.rag_ask, "q");

    expect(toast.error).toHaveBeenCalledWith(
      "No configured AI provider is installed. Install one, or check its command in Settings › AI.",
    );
    expect(h.chat.composer_restore).toBe("q");
    expect(h.chat.provider_check?.status).toBe("missing");
  });
});
