// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { flushSync } from "svelte";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { chat_op_key } from "$lib/features/assistant/domain/chat_op_key";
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

type Harness = ReturnType<typeof create_assistant_run_harness>;

function create_gated_harness() {
  let open_gate!: () => void;
  let break_gate!: (error: Error) => void;
  const probe_gate = new Promise<void>((resolve, reject) => {
    open_gate = resolve;
    break_gate = reject;
  });
  const h = create_assistant_run_harness({ probe_gate });
  return { h, open_gate, break_gate };
}

function ask(h: Harness, question: string): Promise<void> {
  return h.registry.execute(ACTION_IDS.rag_ask, question);
}

function is_busy(h: Harness): boolean {
  return h.stores.op.is_pending(chat_op_key(h.chat.active_id));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("submits that arrive before the provider resolves", () => {
  it.each(["ask", "agent"] as const)(
    "%s: three of them keep each answer in its own message",
    async (mode) => {
      const { h, open_gate } = create_gated_harness();
      h.chat.set_mode(mode);
      const first = ask(h, "q1");
      const second = ask(h, "q2");
      open_gate();
      await settle();

      await h.channel(0).emit(text("a1 "));
      const third = ask(h, "q3");
      await settle();
      expect(h.channels).toHaveLength(1);
      await h.channel(0).emit(text("end"), done);
      await h.channel(1).emit(text("a2"), done);
      await h.channel(2).emit(text("a3"), done);
      await Promise.all([first, second, third]);

      expect(h.transcript(h.chat.active_id ?? "")).toEqual([
        "user:q1",
        "assistant:a1 end",
        "user:q2",
        "assistant:a2",
        "user:q3",
        "assistant:a3",
      ]);
      expect(is_busy(h)).toBe(false);
    },
  );

  it("asks again only once after a double click on Regenerate", async () => {
    const { h, open_gate } = create_gated_harness();
    h.chat.set_provider("claude");
    const { ended } = await h.start_turn("q1");
    await h.channel(0).emit(text("old"), done);
    await ended;
    const reply_id = h.chat.messages.at(-1)?.id;

    h.chat.set_provider("auto");
    const clicks = [
      h.registry.execute(ACTION_IDS.rag_regenerate, reply_id),
      h.registry.execute(ACTION_IDS.rag_regenerate, reply_id),
    ];
    open_gate();
    await settle();
    expect(is_busy(h)).toBe(true);
    await h.channel(1).emit(text("new"), done);
    await Promise.all(clicks);

    expect(h.channels).toHaveLength(2);
    expect(h.transcript(h.chat.active_id ?? "")).toEqual([
      "user:q1",
      "assistant:new",
    ]);
  });

  it("retries only once after a double click on Retry", async () => {
    const { h, open_gate } = create_gated_harness();
    h.chat.set_provider("claude");
    const { ended } = await h.start_turn("q1");
    await h.channel(0).emit({ type: "error", message: "boom" });
    await ended;

    h.chat.set_provider("auto");
    const clicks = [
      h.registry.execute(ACTION_IDS.rag_retry),
      h.registry.execute(ACTION_IDS.rag_retry),
    ];
    open_gate();
    await settle();
    expect(is_busy(h)).toBe(true);
    await h.channel(1).emit(text("new"), done);
    await Promise.all(clicks);

    expect(h.channels).toHaveLength(2);
    expect(h.chat.queued_prompts).toEqual([]);
  });

  it("returns an edit that follows a question to the composer", async () => {
    const { h, open_gate } = create_gated_harness();
    h.open_note("a.md", "hello");
    const asked = ask(h, "q1");
    await h.registry.execute(ACTION_IDS.assistant_edit_open_tab, "shorten");
    expect(h.chat.composer_restore).toBe("shorten");

    open_gate();
    await settle();
    await h.channel(0).emit(text("a1"), done);
    await asked;
    expect(h.channels).toHaveLength(1);
  });
});

describe("a turn that is refused before it starts", () => {
  it("frees the chat, returns its question and keeps the next one queued", async () => {
    const { h, open_gate } = create_gated_harness();
    h.ui.editor_settings.ai_providers = [];
    const asked = [ask(h, "q1"), ask(h, "q2")];
    open_gate();
    await Promise.all(asked);

    expect(is_busy(h)).toBe(false);
    expect(h.chat.queued_prompts.map((p) => p.text)).toEqual(["q2"]);
    expect(h.chat.composer_restore).toBe("q1");
  });

  it("frees the chat when the provider lookup throws", async () => {
    const h = create_assistant_run_harness();
    vi.spyOn(h.kernel, "resolve_provider").mockRejectedValueOnce(
      new Error("probe crashed"),
    );
    await ask(h, "q1").catch(() => undefined);
    expect(is_busy(h)).toBe(false);

    const { ended } = await h.start_turn("q2");
    await h.channel(0).emit(text("a2"), done);
    await ended;
    expect(h.chat.messages.at(-1)?.content).toBe("a2");
  });

  it("frees the chat when an edit has nothing to edit", async () => {
    const h = create_assistant_run_harness();
    await h.registry.execute(ACTION_IDS.assistant_edit_open_tab, "shorten");
    expect(is_busy(h)).toBe(false);
  });
});

describe("a vault switch before the provider resolves", () => {
  it.each(["ask", "agent", "edit"] as const)(
    "%s: starts nothing while the sessions of the new vault still load",
    async (mode) => {
      const { h, open_gate } = create_gated_harness();
      const chat_of_a = h.other_chat();
      h.chat.switch_session(chat_of_a);
      h.chat.set_provider("auto");
      const cleanup = create_assistant_sessions_load_reactor(
        h.sessions,
        h.chat,
        {
          ...h.session_service,
          list_sessions: () => new Promise(() => {}),
        } as never,
        h.vault,
        h.ui,
        h.kernel,
      );
      flushSync();
      h.open_note("a.md", "hello");
      const { ended } = await h.start_turn("only for A", mode);

      h.vault.set_vault(
        create_test_vault({
          id: "vault-b" as VaultId,
          path: "/test/vault-b" as never,
        }),
      );
      flushSync();
      open_gate();
      await settle();

      expect(h.channels).toHaveLength(0);
      expect(h.create_checkpoint).not.toHaveBeenCalled();
      expect(h.transcript(chat_of_a)).toEqual(["user:hi"]);
      await ended;
      cleanup();
    },
  );
});
