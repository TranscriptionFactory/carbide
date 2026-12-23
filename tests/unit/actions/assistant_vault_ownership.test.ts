// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { answer_chat_mcp_query, type RunEvent } from "$lib/features/assistant";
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

const done: RunEvent = { type: "done" };

type Harness = ReturnType<typeof create_assistant_run_harness>;

let cleanups: Array<() => void> = [];

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

async function switching(...args: Parameters<typeof with_vault_switching>) {
  const vaults = await with_vault_switching(...args);
  cleanups.push(vaults.stop_reactor);
  return vaults;
}

// Vault B is open and still shows the chats of vault A.
async function before_the_next_list(h: Harness) {
  const chat_of_a = h.other_chat();
  const session = h.sessions.get(chat_of_a);
  if (!session) throw new Error("no chat");
  const vaults = await switching(h, { "vault-a": [session] });
  await h.registry.execute(ACTION_IDS.rag_switch_session, chat_of_a);
  const load = vaults.hold_next_list();
  vaults.open_vault("vault-b");
  return { vaults, chat_of_a, load };
}

describe("a chat of vault A while the chats of vault B load", () => {
  it("is deleted from vault A", async () => {
    const h = create_assistant_run_harness();
    const { chat_of_a } = await before_the_next_list(h);

    await h.registry.execute(ACTION_IDS.rag_delete_session, chat_of_a);

    expect(h.session_service.delete_session).toHaveBeenCalledExactlyOnceWith(
      "vault-a",
      chat_of_a,
    );
  });

  it.each([
    ["rename", ACTION_IDS.rag_rename_session],
    ["fork", ACTION_IDS.rag_fork],
    ["mode", ACTION_IDS.rag_set_mode],
  ])("%s: is saved in vault A", async (kind, action) => {
    const h = create_assistant_run_harness();
    const { chat_of_a } = await before_the_next_list(h);
    const args: Record<string, unknown[]> = {
      rename: [chat_of_a, "new name"],
      fork: [`${chat_of_a}-u`],
      mode: ["agent"],
    };

    await h.registry.execute(action, ...(args[kind] ?? []));

    expect(h.saves().map((save) => save.vault_id)).toEqual(["vault-a"]);
  });

  it.each(["ask", "agent", "edit"] as const)(
    "%s: starts no turn and keeps the text",
    async (mode) => {
      const h = create_assistant_run_harness();
      h.open_note("b.md", "hello");
      const { vaults, chat_of_a, load } = await before_the_next_list(h);

      const { ended } = await h.start_turn("for A", mode);
      load();
      await settle();
      expect(h.channels).toHaveLength(0);
      await ended;

      expect(h.saves().map((save) => save.vault_id)).not.toContain("vault-b");
      await vaults.switch_vault("vault-a");
      await h.registry.execute(ACTION_IDS.rag_switch_session, chat_of_a);
      expect(h.chat.draft).toBe("for A");
    },
  );
});

describe("a query whose retrieval spans a vault switch", () => {
  function gated_retrieval() {
    let open_gate!: () => void;
    const retrieval_gate = new Promise<void>((resolve) => {
      open_gate = resolve;
    });
    return { h: create_assistant_run_harness({ retrieval_gate }), open_gate };
  }

  it("starts no run for an MCP client and says that the vault changed", async () => {
    const { h, open_gate } = gated_retrieval();
    const vaults = await switching(h);
    const answer = answer_chat_mcp_query(
      h.chat_service,
      () => h.kernel.resolve_provider("claude"),
      h.ui.editor_settings,
      { id: 1, question: "q", folder: null, tag: null },
    );
    await settle();

    await vaults.switch_vault("vault-b");
    open_gate();
    await settle();

    expect(h.channels).toHaveLength(0);
    expect((await answer).error).toContain("the open vault changed");
  });

  it("still answers when the vault stays open", async () => {
    const { h, open_gate } = gated_retrieval();
    const answer = answer_chat_mcp_query(
      h.chat_service,
      () => h.kernel.resolve_provider("claude"),
      h.ui.editor_settings,
      { id: 1, question: "q", folder: null, tag: null },
    );
    open_gate();
    await settle();
    await h.channel(0).emit({ type: "text", text: "a" }, done);

    expect(await answer).toMatchObject({ answer: "a", error: null });
  });
});

describe("the scope of the composer", () => {
  it("does not go to the next vault, and stays with its chat", async () => {
    const h = create_assistant_run_harness();
    const chat_of_a = h.other_chat();
    const session = h.sessions.get(chat_of_a);
    if (!session) throw new Error("no chat");
    const scope = { notes: ["walrus.md"] };
    const vaults = await switching(h, { "vault-a": [{ ...session, scope }] });
    await h.registry.execute(ACTION_IDS.rag_switch_session, chat_of_a);
    expect(h.chat.scope).toEqual(scope);

    await vaults.switch_vault("vault-b");
    expect(h.chat.scope).toEqual({});

    await vaults.switch_vault("vault-a");
    await h.registry.execute(ACTION_IDS.rag_switch_session, chat_of_a);
    expect(h.chat.scope).toEqual(scope);
  });

  it("does not go to the next vault from a chat with no question", async () => {
    const h = create_assistant_run_harness();
    const vaults = await switching(h);
    h.chat.set_scope({ notes: ["walrus.md"] });

    await vaults.switch_vault("vault-b");

    expect(h.chat.scope).toEqual({});
  });
});
