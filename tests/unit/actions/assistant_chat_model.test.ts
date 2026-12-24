// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { migrate_stored_session } from "$lib/features/assistant/types/assistant_session_model";
import type { RunEvent } from "$lib/features/assistant";
import type { AiProviderConfig } from "$lib/shared/types/ai_provider_config";
import { create_assistant_run_harness } from "../helpers/assistant_run_harness";

vi.mock("svelte-sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

type Harness = ReturnType<typeof create_assistant_run_harness>;

const done: RunEvent = { type: "done" };
const api = (id: string, model: string): AiProviderConfig => ({
  id,
  name: id,
  transport: { kind: "api", base_url: `http://localhost/${id}` },
  model,
});

let live: Harness[] = [];

afterEach(() => {
  for (const h of live) h.kernel.stop_all();
  live = [];
});

function harness(): Harness {
  const h = create_assistant_run_harness();
  h.ui.editor_settings.ai_providers = [
    api("first", "large"),
    api("second", "other"),
  ];
  h.ui.editor_settings.ai_default_provider_id = "first";
  h.chat.set_provider("first");
  live.push(h);
  return h;
}

async function model_used(
  h: Harness,
  mode: "ask" | "agent" | "edit" = "ask",
): Promise<string | undefined> {
  const index = h.channels.length;
  const { ended } = await h.start_turn("q", mode);
  const { model } = h.channel(index).request.provider_config;
  await h.channel(index).emit({ type: "text", text: "a" }, done);
  await ended;
  return model;
}

describe("the model of a chat", () => {
  it.each(["ask", "agent", "edit"] as const)(
    "%s: runs with the model that the user picked",
    async (mode) => {
      const h = harness();
      h.open_note("a.md", "hello");
      h.chat.set_model({ provider_id: "first", model: "small" });

      expect(await model_used(h, mode)).toBe("small");
    },
  );

  it("does not change the provider or another chat", async () => {
    const h = harness();
    h.chat.set_model({ provider_id: "first", model: "small" });
    await model_used(h);

    await h.registry.execute(ACTION_IDS.rag_new_chat);

    expect(h.chat.model_choice).toBeNull();
    expect(await model_used(h)).toBe("large");
    expect(h.ui.editor_settings.ai_providers[0]?.model).toBe("large");
  });

  it("does not go to another provider, and stays for its own", async () => {
    const h = harness();
    h.chat.set_model({ provider_id: "first", model: "small" });

    h.chat.set_provider("second");
    expect(await model_used(h)).toBe("other");
    h.chat.set_provider("first");
    expect(await model_used(h)).toBe("small");
  });

  it("goes back to the model of the provider", async () => {
    const h = harness();
    h.chat.set_model({ provider_id: "first", model: "small" });
    h.chat.set_model(null);

    expect(await model_used(h)).toBe("large");
  });

  it("is refused with its provider when the provider is removed", async () => {
    const h = harness();
    h.chat.set_model({ provider_id: "first", model: "small" });
    h.ui.editor_settings.ai_providers = [api("second", "other")];

    await h.registry.execute(ACTION_IDS.rag_ask, "q");

    expect(h.channels).toHaveLength(0);
    expect(h.chat.composer_restore).toBe("q");
  });

  it("is saved with the chat and comes back when the chat opens", async () => {
    const h = harness();
    h.chat.set_model({ provider_id: "first", model: "small" });
    await model_used(h);
    const id = h.chat.active_id ?? "";
    const saved = h.save_session.mock.calls.at(-1)?.[1];
    if (!saved) throw new Error("not saved");
    const from_disk = migrate_stored_session(
      JSON.parse(JSON.stringify(saved)) as typeof saved,
    );

    h.sessions.hydrate([from_disk], "vault-a");
    h.chat.reset_view_state();
    expect(h.chat.model_choice).toBeNull();
    h.chat.switch_session(id);

    expect(h.chat.model_choice).toEqual({
      provider_id: "first",
      model: "small",
    });
  });

  it("goes with a fork, and not with a deleted chat", async () => {
    const h = harness();
    h.chat.set_model({ provider_id: "first", model: "small" });
    await model_used(h);

    const fork = h.chat.fork_session(h.chat.messages[0]?.id ?? "") ?? "";
    h.chat.switch_session(h.other_chat());
    expect(h.chat.model_choice).toBeNull();
    h.chat.switch_session(fork);
    expect(h.chat.model_choice?.model).toBe("small");

    await h.registry.execute(ACTION_IDS.rag_delete_session, fork);
    expect(h.chat.model_choice).toBeNull();
  });
});
