// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { chat_op_key } from "$lib/features/assistant/application/chat_actions";
import { format_edit_block } from "$lib/features/assistant/domain/edit_blocks";
import type { RunEvent } from "$lib/features/assistant";
import { create_assistant_sessions_load_reactor } from "$lib/reactors/assistant_sessions_load.reactor.svelte";
import type { VaultId } from "$lib/shared/types/ids";
import { create_test_vault } from "../helpers/test_fixtures";
import {
  create_assistant_run_harness,
  settle,
} from "../helpers/assistant_run_harness";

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

const text = (value: string): RunEvent => ({ type: "text", text: value });
const done: RunEvent = { type: "done" };
const permission: RunEvent = {
  type: "permission_request",
  request_id: "p1",
  tool_call_id: "t1",
  name: "Write",
  kind: "edit",
  input_summary: "{}",
  paths: ["a.md"],
  mutating: true,
  options: [],
};

type Harness = ReturnType<typeof create_assistant_run_harness>;

function is_composer_busy(h: Harness): boolean {
  return h.chat.is_loading || h.chat.streaming_id !== null;
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("a chat switch during an agent run", () => {
  it("keeps the output and the provider session in the first chat, and saves it", async () => {
    const h = create_assistant_run_harness();
    const other = h.other_chat();
    const { ended, session_id } = await h.start_turn("agent job", "agent");
    await h.registry.execute(ACTION_IDS.rag_switch_session, other);

    await h
      .channel(0)
      .emit(
        { type: "session", provider_session_id: "prov-a" },
        text("output of A"),
      );

    expect(h.transcript(other)).toEqual(["user:hi"]);
    expect(h.sessions.get(other)?.agent_session_id).toBeUndefined();
    expect(is_composer_busy(h)).toBe(false);

    await h.channel(0).emit(done);
    await ended;

    expect(h.transcript(session_id)).toEqual([
      "user:agent job",
      "assistant:output of A",
    ]);
    expect(h.sessions.get(session_id)?.agent_session_id).toBe("prov-a");
    expect(h.transcript(other)).toEqual(["user:hi"]);
    expect(h.saves()).toEqual([
      {
        vault_id: "vault-a",
        id: session_id,
        transcript: ["user:agent job", "assistant:output of A"],
      },
    ]);
  });

  it("shows the live turn again when the user returns to its chat", async () => {
    const h = create_assistant_run_harness();
    const other = h.other_chat();
    const { ended, session_id } = await h.start_turn("agent job", "agent");
    await h.registry.execute(ACTION_IDS.rag_switch_session, other);
    await h.channel(0).emit(text("half"));

    await h.registry.execute(ACTION_IDS.rag_switch_session, session_id);
    expect(h.chat.streaming_id).toBe(h.chat.messages.at(-1)?.id);

    await h.registry.execute(ACTION_IDS.rag_agent_abort);
    await ended;
    expect(h.channel(0).request.signal?.aborted).toBe(true);
    expect(is_composer_busy(h)).toBe(false);
    expect(h.chat.messages.at(-1)?.stopped).toBe(true);
  });

  it("shows a failure that happened while another chat was open", async () => {
    const h = create_assistant_run_harness();
    const other = h.other_chat();
    const { ended, session_id } = await h.start_turn("agent job", "agent");
    await h.registry.execute(ACTION_IDS.rag_switch_session, other);

    await h.channel(0).emit({ type: "error", message: "CLI crashed" });
    await ended;
    expect(h.chat.error).toBeNull();

    await h.registry.execute(ACTION_IDS.rag_switch_session, session_id);
    expect(h.chat.error).not.toBeNull();
    expect(is_composer_busy(h)).toBe(false);
  });
});

describe("a new chat during a run", () => {
  it("shows the next answer after an agent event arrives with no chat open", async () => {
    const h = create_assistant_run_harness();
    const first = await h.start_turn("agent job", "agent");
    await h.registry.execute(ACTION_IDS.rag_new_chat);
    await h.channel(0).emit(text("A output"));
    expect(h.chat.streaming_id).toBeNull();

    const second = await h.start_turn("second question");
    await h.channel(1).emit(text("answer to second"), done);
    await second.ended;

    expect(h.transcript(second.session_id)).toEqual([
      "user:second question",
      "assistant:answer to second",
    ]);

    await h.channel(0).emit(done);
    await first.ended;
    expect(h.transcript(first.session_id)).toEqual([
      "user:agent job",
      "assistant:A output",
    ]);
  });

  it("finishes and saves an Ask turn in the chat that asked", async () => {
    const h = create_assistant_run_harness();
    const { ended, session_id } = await h.start_turn("important question");
    await h.channel(0).emit(text("long partial"));

    await h.registry.execute(ACTION_IDS.rag_new_chat);
    expect(is_composer_busy(h)).toBe(false);
    await h.channel(0).emit(text(" answer"), done);
    await ended;

    expect(h.chat.messages).toEqual([]);
    expect(h.saves()).toEqual([
      {
        vault_id: "vault-a",
        id: session_id,
        transcript: [
          "user:important question",
          "assistant:long partial answer",
        ],
      },
    ]);
  });

  it("holds a question whose chat was left before the provider resolved", async () => {
    const h = create_assistant_run_harness();
    const { session_id } = await h.start_turn("first");
    await h.channel(0).emit(text("ok"), done);
    const other = h.other_chat();

    const asked = h.registry.execute(ACTION_IDS.rag_ask, "for the first chat");
    h.chat.switch_session(other);
    await asked;

    expect(h.channels).toHaveLength(1);
    expect(h.transcript(other)).toEqual(["user:hi"]);
    await h.registry.execute(ACTION_IDS.rag_switch_session, session_id);
    expect(h.chat.composer_restore).toBe("for the first chat");
  });

  it("returns a queued prompt to the composer of its own chat", async () => {
    const h = create_assistant_run_harness();
    const { ended, session_id } = await h.start_turn("first");
    await h.registry.execute(ACTION_IDS.rag_ask, "queued");
    await h.registry.execute(ACTION_IDS.rag_new_chat);
    expect(h.chat.queued_prompt).toBeNull();

    await h.channel(0).emit(text("ok"), done);
    await ended;

    expect(h.channels).toHaveLength(1);
    expect(h.chat.composer_restore).toBeNull();
    await h.registry.execute(ACTION_IDS.rag_switch_session, session_id);
    expect(h.chat.composer_restore).toBe("queued");
  });
});

describe("a chat delete during a run", () => {
  it.each(["ask", "agent"] as const)(
    "of another chat leaves the %s turn alone",
    async (mode) => {
      const h = create_assistant_run_harness();
      const other = h.other_chat();
      const { ended, session_id } = await h.start_turn("live", mode);
      await h.channel(0).emit(text("part one "));

      await h.registry.execute(ACTION_IDS.rag_delete_session, other);
      expect(is_composer_busy(h)).toBe(true);
      await h.channel(0).emit(text("part two"), done);
      await ended;

      expect(h.transcript(session_id)).toEqual([
        "user:live",
        "assistant:part one part two",
      ]);
      expect(is_composer_busy(h)).toBe(false);
      expect(h.saves().map((save) => save.id)).toEqual([session_id]);
    },
  );

  it.each(["ask", "agent"] as const)(
    "of its own chat stops the %s run and does not bring the chat back",
    async (mode) => {
      const h = create_assistant_run_harness();
      const { ended, session_id } = await h.start_turn("live", mode);
      await h.channel(0).emit(text("part one "));

      await h.registry.execute(ACTION_IDS.rag_delete_session, session_id);
      expect(is_composer_busy(h)).toBe(false);
      await ended;

      expect(h.channel(0).request.signal?.aborted).toBe(true);
      expect(h.sessions.sessions).toEqual([]);
      expect(h.saves()).toEqual([]);
    },
  );

  it("before the checkpoint ends keeps the agent from starting", async () => {
    const h = create_assistant_run_harness();
    let release!: () => void;
    h.create_checkpoint.mockImplementation(
      () =>
        new Promise((resolve) => {
          release = () => {
            resolve({ status: "no_repo" });
          };
        }),
    );
    const { ended, session_id } = await h.start_turn("live", "agent");

    await h.registry.execute(ACTION_IDS.rag_delete_session, session_id);
    release();
    await ended;

    expect(h.channels).toHaveLength(0);
  });
});

describe("two runs in two chats", () => {
  it("gives each chat its own events, and Stop ends only the open chat's run", async () => {
    const h = create_assistant_run_harness();
    const first = await h.start_turn("job one", "agent");
    await h.registry.execute(ACTION_IDS.rag_new_chat);
    const second = await h.start_turn("job two", "agent");

    await h.channel(0).emit(text("one "));
    await h.channel(1).emit(text("two "));
    await h.registry.execute(ACTION_IDS.rag_agent_abort);
    await second.ended;

    expect(h.channel(1).request.signal?.aborted).toBe(true);
    expect(h.channel(0).request.signal?.aborted).toBe(false);
    expect(is_composer_busy(h)).toBe(false);

    await h.channel(0).emit(text("more"), done);
    await first.ended;
    expect(h.transcript(first.session_id)).toEqual([
      "user:job one",
      "assistant:one more",
    ]);
    expect(h.transcript(second.session_id)).toEqual([
      "user:job two",
      "assistant:two ",
    ]);
  });
});

describe("the end of an agent turn", () => {
  it("closes a permission prompt that was never answered", async () => {
    const h = create_assistant_run_harness();
    const { ended } = await h.start_turn("agent job", "agent");
    await h.channel(0).emit(permission, done);
    await ended;

    const event = h.chat.messages.at(-1)?.tool_events?.[0];
    expect(event?.permission?.resolved).toBeDefined();
    expect(is_composer_busy(h)).toBe(false);
  });
});

describe("a vault switch during a run", () => {
  function switch_vault(h: Harness) {
    h.vault.set_vault(
      create_test_vault({
        id: "vault-b" as VaultId,
        path: "/test/vault-b" as never,
      }),
    );
    flushSync();
  }

  async function mount_reactor(h: Harness) {
    const cleanup = create_assistant_sessions_load_reactor(
      h.sessions,
      h.chat,
      h.session_service as never,
      h.vault,
      h.ui,
      h.kernel,
    );
    flushSync();
    await settle();
    return cleanup;
  }

  it.each(["ask", "agent"] as const)(
    "stops the %s run and saves the stopped turn in the first vault",
    async (mode) => {
      const h = create_assistant_run_harness();
      const cleanup = await mount_reactor(h);
      const { ended, session_id } = await h.start_turn("q in A", mode);
      await h.channel(0).emit(text("half an answer"));

      switch_vault(h);
      await ended;
      await settle();

      expect(h.channel(0).request.signal?.aborted).toBe(true);
      expect(h.saves()).toEqual([
        {
          vault_id: "vault-a",
          id: session_id,
          transcript: ["user:q in A", "assistant:half an answer"],
        },
      ]);
      const saved = h.save_session.mock.calls[0]?.[1];
      expect(saved?.messages.at(-1)?.stopped).toBe(true);
      expect(h.sessions.sessions).toEqual([]);
      expect(is_composer_busy(h)).toBe(false);
      cleanup();
    },
  );

  it("saves the question of a turn that is still searching, and stops it", async () => {
    let release!: () => void;
    const retrieval_gate = new Promise<void>((resolve) => (release = resolve));
    const h = create_assistant_run_harness({ retrieval_gate });
    const cleanup = await mount_reactor(h);
    const { ended, session_id } = await h.start_turn("slow question");

    switch_vault(h);
    release();
    await ended;

    expect(h.channels.every((c) => c.request.signal?.aborted)).toBe(true);
    expect(h.saves()).toEqual([
      {
        vault_id: "vault-a",
        id: session_id,
        transcript: ["user:slow question"],
      },
    ]);
    cleanup();
  });

  it("saves the stopped turn when the vault closes with no other vault", async () => {
    const h = create_assistant_run_harness();
    const cleanup = await mount_reactor(h);
    const { ended, session_id } = await h.start_turn("q in A");

    h.vault.clear();
    flushSync();
    await ended;

    expect(h.saves().map((save) => [save.vault_id, save.id])).toEqual([
      ["vault-a", session_id],
    ]);
    cleanup();
  });

  it("keeps an edit of the first vault out of the second vault's review queue", async () => {
    const h = create_assistant_run_harness();
    const cleanup = await mount_reactor(h);
    h.open_note("private-a.md", "secret of A");
    const { ended, session_id } = await h.start_turn("fix it", "edit");

    switch_vault(h);
    await h.channel(0).emit(text(format_edit_block("secret", "SECRET")), done);
    await ended;

    expect(h.channel(0).request.signal?.aborted).toBe(true);
    expect(h.proposals.proposals).toEqual([]);
    expect(h.stores.op.is_pending(chat_op_key(session_id))).toBe(false);
    cleanup();
  });

  it("drops an edit result that arrives before the switch is observed", async () => {
    const h = create_assistant_run_harness();
    h.open_note("private-a.md", "secret of A");
    const { ended } = await h.start_turn("fix it", "edit");

    switch_vault(h);
    await h.channel(0).emit(text(format_edit_block("secret", "SECRET")), done);
    await ended;

    expect(h.proposals.proposals).toEqual([]);
  });
});

describe("a chat switch during an edit", () => {
  it("proposes the edit and reports it in the chat that asked", async () => {
    const h = create_assistant_run_harness();
    const other = h.other_chat();
    h.open_note("a.md", "hello world");
    const { ended, session_id } = await h.start_turn("greet", "edit");
    await h.registry.execute(ACTION_IDS.rag_switch_session, other);

    await h.channel(0).emit(text(format_edit_block("hello", "goodbye")), done);
    await ended;

    expect(h.proposals.pending[0]?.origin.session_id).toBe(session_id);
    expect(h.transcript(session_id)[1]).toContain("Proposed 1 change");
    expect(h.transcript(other)).toEqual(["user:hi"]);
  });
});
