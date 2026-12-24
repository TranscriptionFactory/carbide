import { describe, expect, it, vi } from "vitest";
import { OpStore } from "$lib/app/orchestration/op_store.svelte";
import {
  AgentRunner,
  AssistantChatStore,
  AssistantSessionStore,
  type RunEvent,
} from "$lib/features/assistant";
import { AssistantProposalStore } from "$lib/features/assistant/state/assistant_proposal_store.svelte";
import { VaultStore } from "$lib/features/vault";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import { create_test_run_starter } from "../../adapters/test_run_starter";
import { create_test_proposal_producer } from "../helpers/test_agent_proposals";
import { create_test_vault } from "../helpers/test_fixtures";

const provider: AiProviderConfig = {
  id: "local",
  name: "Local",
  transport: { kind: "api", base_url: "http://localhost:1" },
};

function make_harness(script: () => RunEvent[]) {
  const chat = new AssistantChatStore(new AssistantSessionStore());
  chat.set_mode("agent");
  const vault_store = new VaultStore();
  vault_store.set_vault(create_test_vault());
  const starter = create_test_run_starter(script);
  const runner = new AgentRunner(
    starter,
    chat,
    vault_store,
    {
      create_checkpoint: () =>
        Promise.resolve({ status: "created" as const, sha: "anchor" }),
    },
    vi.fn(),
    vi.fn(),
    create_test_proposal_producer(),
    () => Promise.resolve({ mtime_ms: 1_000, markdown: "" }),
    { proposals: new AssistantProposalStore(), ops: new OpStore() },
    () => Promise.resolve(),
    () => [],
  );
  const send = async (prompt: string) => {
    chat.add_user_message(prompt);
    await runner.run_turn(provider, prompt, "native");
  };
  return { chat, starter, vault_store, send };
}

function edit(path: string): RunEvent[] {
  return [
    {
      type: "tool_start",
      id: path,
      name: "edit_note",
      kind: "edit",
      input_summary: `{"path":"${path}"}`,
      paths: [path],
      mutating: true,
      locations: [],
    },
    {
      type: "tool_end",
      id: path,
      name: "edit_note",
      ok: true,
      paths: [path],
      mutating: true,
    },
  ];
}

describe("a native turn that stops at the step cap", () => {
  const capped: RunEvent = {
    type: "done",
    stats: { num_turns: 16, stopped_at_cap: true },
  };

  it("says that it stopped, after how many steps, and how to go on", async () => {
    const { chat, send } = make_harness(() => [...edit("a.md"), capped]);

    await send("tag all notes");

    const notice = chat.messages.at(-1)?.content ?? "";
    expect(notice).toContain("Stopped after 16 steps");
    expect(notice).toContain('"continue"');
  });

  it("says so also when the turn changed no note", async () => {
    const { chat, send } = make_harness(() => [capped]);

    await send("look at all notes");

    expect(chat.messages.at(-1)?.content).toContain("Stopped after 16 steps");
  });

  it("says nothing when the turn ended by itself", async () => {
    const { chat, send } = make_harness(() => [
      { type: "text", text: "All tagged." },
      { type: "done", stats: { num_turns: 16, stopped_at_cap: false } },
    ]);

    await send("tag all notes");

    expect(chat.messages.at(-1)?.content).toBe("All tagged.");
  });

  it("writes no notice when another vault is open at the end", async () => {
    const { chat, vault_store, send } = make_harness(() => {
      vault_store.clear();
      return [{ type: "text", text: "Working." }, capped];
    });

    await send("tag all notes");

    expect(chat.messages.at(-1)?.content).toBe("Working.");
  });
});

describe("a turn that the agent stopped for its own reason", () => {
  it.each([
    ["max_tokens", "The agent reached its output limit"],
    ["max_turn_requests", "The agent reached its limit of steps"],
    ["refusal", "The agent refused to continue"],
  ] as const)("says why after %s", async (stop_reason, text) => {
    const { chat, send } = make_harness(() => [
      { type: "text", text: "Working." },
      { type: "done", stats: { num_turns: 1, stop_reason } },
    ]);

    await send("tag all notes");

    const notice = chat.messages.at(-1);
    expect(notice?.content).toContain(text);
    expect(notice).toMatchObject({ role: "assistant", notice: true });
    expect(chat.messages.filter((m) => m.content.includes(text))).toHaveLength(
      1,
    );
  });

  it("writes no notice when another vault is open at the end", async () => {
    const { chat, vault_store, send } = make_harness(() => {
      vault_store.clear();
      return [
        { type: "text", text: "Working." },
        { type: "done", stats: { stop_reason: "refusal" } },
      ];
    });

    await send("tag all notes");

    expect(chat.messages.at(-1)?.content).toBe("Working.");
  });
});

describe("a follow-up native turn", () => {
  it("sends the tools that the earlier turn ran", async () => {
    const { starter, send } = make_harness(() => [
      ...edit("one.md"),
      ...edit("two.md"),
      { type: "text", text: "Done." },
      { type: "done" },
    ]);

    await send("edit my notes");
    await send("undo the second one");

    const request = starter.specs[1]?.request;
    if (request?.mode !== "agent") throw new Error("expected an agent run");
    const reply = request.history.find((m) => m.role === "assistant");
    expect(reply?.content).toMatch(/^Done\./);
    expect(reply?.content).toContain("edit_note one.md: ok");
    expect(reply?.content).toContain("edit_note two.md: ok");
  });
});
