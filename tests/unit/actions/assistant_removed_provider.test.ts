import { beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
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

beforeEach(() => {
  vi.clearAllMocks();
});

const REASON =
  'The AI provider "ollama" is no longer in Settings. Choose another provider.';

async function chat_with_a_removed_provider() {
  const h = create_assistant_run_harness();
  h.open_note("a.md", "private text");
  h.chat.set_provider("ollama");
  const { ended } = await h.start_turn("q1");
  await h.channel(0).emit({ type: "text", text: "a1" }, { type: "done" });
  await ended;
  h.ui.editor_settings.ai_providers = h.ui.editor_settings.ai_providers.filter(
    (provider) => provider.id !== "ollama",
  );
  return h;
}

describe("a chat whose provider was removed", () => {
  it.each(["ask", "agent", "edit"] as const)(
    "%s: sends nothing, keeps the text and asks for a provider",
    async (mode) => {
      const h = await chat_with_a_removed_provider();
      const { ended } = await h.start_turn("q2", mode);
      // The start sources send to another provider, whose run must then end.
      if (h.channels.length > 1) await h.channel(1).emit({ type: "done" });
      await ended;

      expect(h.channels).toHaveLength(1);
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(REASON);
      expect(h.chat.composer_restore).toBe("q2");
      expect(h.transcript(h.chat.active_id ?? "")).toEqual([
        "user:q1",
        "assistant:a1",
      ]);
    },
  );

  it.each([ACTION_IDS.rag_retry, ACTION_IDS.rag_regenerate])(
    "%s: sends nothing and keeps the old reply",
    async (action) => {
      const h = await chat_with_a_removed_provider();
      const ended = h.registry.execute(action, h.chat.last_reply_id);
      await settle();
      if (h.channels.length > 1) await h.channel(1).emit({ type: "done" });
      await ended;

      expect(h.channels).toHaveLength(1);
      expect(h.transcript(h.chat.active_id ?? "")).toEqual([
        "user:q1",
        "assistant:a1",
      ]);
    },
  );

  it("names the missing provider in the check of the panel", async () => {
    const h = await chat_with_a_removed_provider();
    await h.registry.execute(ACTION_IDS.rag_check_provider);
    expect(h.chat.provider_check).toEqual({
      status: "missing",
      reason: REASON,
    });
  });

  it("answers again after the user chose a provider", async () => {
    const h = await chat_with_a_removed_provider();
    h.chat.set_provider("claude");
    const { ended } = await h.start_turn("q2");
    await h.channel(1).emit({ type: "text", text: "a2" }, { type: "done" });
    await ended;
    expect(h.channel(1).request.provider_config.id).toBe("claude");
  });
});
