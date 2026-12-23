// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { RunEvent, TransportRequest } from "$lib/features/assistant";
import {
  create_assistant_run_harness,
  settle,
} from "../helpers/assistant_run_harness";
import { with_vault_switching } from "../helpers/assistant_vault_switch";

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

type Harness = ReturnType<typeof create_assistant_run_harness>;

const text = (value: string): RunEvent => ({ type: "text", text: value });
const done: RunEvent = { type: "done" };

async function agent_turn(h: Harness, index: number, prompt: string) {
  const { ended } = await h.start_turn(prompt, "agent");
  await h
    .channel(index)
    .emit(
      { type: "session", provider_session_id: "provider-1" },
      text(`reply to ${prompt}`),
      done,
    );
  await ended;
}

function agent_request(request: TransportRequest) {
  if (request.request.mode !== "agent") throw new Error("not an agent run");
  return request.request;
}

function history_text(request: TransportRequest): string {
  return JSON.stringify(agent_request(request).history);
}

function edited(id: string, path: string) {
  return {
    id,
    name: "Edit",
    kind: "edit" as const,
    input_summary: path,
    paths: [path],
    ok: true,
  };
}

describe("a fork of an agent chat", () => {
  it("starts its own provider session with the kept turns as history", async () => {
    const h = create_assistant_run_harness();
    await agent_turn(h, 0, "first");
    await agent_turn(h, 1, "second");
    const original = h.chat.active_id ?? "";
    expect(agent_request(h.channel(1).request).resume_session_id).toBe(
      "provider-1",
    );

    const kept = h.chat.messages.find((m) => m.content === "reply to first");
    await h.registry.execute(ACTION_IDS.rag_fork, kept?.id);
    await agent_turn(h, 2, "third");

    const { request } = h.channel(2);
    expect(agent_request(request).resume_session_id).toBeUndefined();
    expect(history_text(request)).toContain("reply to first");
    expect(history_text(request)).not.toContain("second");
    expect(h.sessions.get(original)?.agent_session_id).toBe("provider-1");
  });

  it("starts with Auto-approve off, and the original keeps it on", async () => {
    const h = create_assistant_run_harness();
    await agent_turn(h, 0, "first");
    const original = h.chat.active_id ?? "";
    h.chat.set_auto_approve(true);

    await h.registry.execute(ACTION_IDS.rag_fork, h.chat.messages.at(-1)?.id);

    expect(h.chat.auto_approve).toBe(false);
    expect(h.chat.active?.auto_approve).toBe(false);
    expect(h.save_session.mock.calls.at(-1)?.[1].auto_approve).toBe(false);
    await agent_turn(h, 1, "next");
    expect(agent_request(h.channel(1).request).auto_approve).toBe(false);
    h.chat.switch_session(original);
    expect(h.chat.auto_approve).toBe(true);
  });

  it("lists only the files that its own turns changed", async () => {
    const h = create_assistant_run_harness();
    const { chat } = h;
    chat.switch_session(h.other_chat());
    const turns = [
      edited("1", `${String(h.vault.vault?.path)}/a.md`),
      edited("2", "sub/b.md"),
    ];
    const replies = turns.map((event) => {
      const reply = chat.add_assistant_message("ok", []);
      h.sessions.update_message(chat.active_id ?? "", reply.id, {
        tool_events: [event],
      });
      return reply.id;
    });
    chat.add_changed_files(["a.md", "sub/b.md"]);

    await h.registry.execute(ACTION_IDS.rag_fork, replies[0]);

    expect(chat.active?.changed_files).toEqual(["a.md"]);
  });

  it.each(["relative", "absolute"])(
    "does not list a note at the root for a note of the same name in a folder (%s path)",
    async (form) => {
      const h = create_assistant_run_harness();
      const root = form === "absolute" ? `${String(h.vault.vault?.path)}/` : "";
      const { chat } = h;
      chat.switch_session(h.other_chat());
      const kept = chat.add_assistant_message("ok", []);
      h.sessions.update_message(chat.active_id ?? "", kept.id, {
        tool_events: [edited("1", `${root}notes/a.md`)],
      });
      chat.add_changed_files(["a.md", "notes/a.md"]);

      await h.registry.execute(ACTION_IDS.rag_fork, kept.id);

      expect(chat.active?.changed_files).toEqual(["notes/a.md"]);
    },
  );
});

describe("a reply that is dropped for a new one", () => {
  it("does not stay in the provider session of the agent", async () => {
    const h = create_assistant_run_harness();
    await agent_turn(h, 0, "first");
    await agent_turn(h, 1, "second");

    const again = h.registry.execute(
      ACTION_IDS.rag_regenerate,
      h.chat.last_reply_id,
    );
    await settle();
    const { request } = h.channel(2);
    await h.channel(2).emit(text("new"), done);
    await again;

    expect(agent_request(request).resume_session_id).toBeUndefined();
    expect(history_text(request)).toContain("reply to first");
    expect(history_text(request)).not.toContain("reply to second");
  });

  it("keeps the provider session when the run is refused", async () => {
    const h = create_assistant_run_harness();
    await agent_turn(h, 0, "first");
    h.create_checkpoint.mockResolvedValueOnce({ status: "failed" } as never);
    h.stores.git.pull_in_progress = "merge";

    await h.registry.execute(ACTION_IDS.rag_regenerate, h.chat.last_reply_id);

    expect(h.chat.messages.at(-1)?.content).toBe("reply to first");
    expect(h.chat.active?.agent_session_id).toBe("provider-1");
  });

  it("keeps the provider session when no reply is dropped", async () => {
    const h = create_assistant_run_harness();
    await agent_turn(h, 0, "first");
    h.chat.add_user_message("failed", { kind: "agent" });

    h.chat.drop_last_reply();

    expect(h.chat.active?.agent_session_id).toBe("provider-1");
  });
});

describe("consent of the chat that was open", () => {
  function open_agent_chat(h: Harness): string {
    const id = h.other_chat("agent chat");
    h.chat.switch_session(id);
    h.chat.set_mode("agent");
    h.chat.set_auto_approve(true);
    return id;
  }

  it("does not go to the next vault, and returns with its chat", async () => {
    const h = create_assistant_run_harness();
    const id = open_agent_chat(h);
    const session = h.sessions.get(id);
    if (!session) throw new Error("no chat");
    const vaults = await with_vault_switching(h, { "vault-a": [session] });

    await vaults.switch_vault("vault-b");
    expect([h.chat.mode, h.chat.auto_approve]).toEqual(["ask", false]);

    await vaults.switch_vault("vault-a");
    await h.registry.execute(ACTION_IDS.rag_switch_session, id);
    expect([h.chat.mode, h.chat.auto_approve]).toEqual(["agent", true]);
    vaults.stop_reactor();
  });

  it("goes with the chat when it is deleted", async () => {
    const h = create_assistant_run_harness();
    const id = open_agent_chat(h);

    await h.registry.execute(ACTION_IDS.rag_delete_session, id);

    expect([h.chat.mode, h.chat.auto_approve]).toEqual(["ask", false]);
  });

  it("stays when a different chat is deleted", async () => {
    const h = create_assistant_run_harness();
    const other = h.other_chat();
    const id = open_agent_chat(h);

    await h.registry.execute(ACTION_IDS.rag_delete_session, other);

    expect(h.chat.active_id).toBe(id);
    expect([h.chat.mode, h.chat.auto_approve]).toEqual(["agent", true]);
  });
});
