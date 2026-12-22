import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import { create_assistant_transport_tauri_adapter } from "$lib/features/assistant/adapters/assistant_transport_tauri_adapter";
import {
  create_assistant_run_harness,
  settle,
} from "../helpers/assistant_run_harness";

const { listeners } = vi.hoisted(() => ({
  listeners: [] as ((event: { payload: unknown }) => void)[],
}));

vi.mock("$lib/shared/a11y/live_announcer.svelte", () => ({
  announce: vi.fn(),
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: vi.fn((_name: string, handler: (typeof listeners)[number]) => {
    listeners.push(handler);
    return Promise.resolve(vi.fn());
  }),
}));
vi.mock("$lib/shared/adapters/tauri_invoke", () => ({
  tauri_invoke: vi.fn(() => Promise.resolve(undefined)),
}));

async function stop_a_live_agent_turn() {
  const h = create_assistant_run_harness({
    transport: create_assistant_transport_tauri_adapter(),
  });
  const { ended } = await h.start_turn("agent job", "agent");
  listeners[0]?.({ payload: { type: "text", delta: "half" } });
  await settle();
  expect(h.chat.streaming_id).not.toBeNull();

  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  await h.registry.execute(ACTION_IDS.rag_agent_abort);
  return { h, ended };
}

beforeEach(() => {
  listeners.length = 0;
});

afterEach(() => {
  vi.useRealTimers();
});

describe("the composer after Stop", () => {
  it("keeps the Stop state until the backend ends the run", async () => {
    const { h, ended } = await stop_a_live_agent_turn();
    await vi.advanceTimersByTimeAsync(9_000);
    expect(h.chat.streaming_id).not.toBeNull();

    listeners[0]?.({ payload: { type: "error", message: "aborted" } });
    await ended;

    expect(h.chat.streaming_id).toBeNull();
    expect(h.chat.error).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves the Stop state when the end event never comes", async () => {
    const { h, ended } = await stop_a_live_agent_turn();
    await vi.advanceTimersByTimeAsync(14_999);
    expect(h.chat.streaming_id).not.toBeNull();

    await vi.advanceTimersByTimeAsync(1);
    await ended;

    expect(h.chat.streaming_id).toBeNull();
    expect(h.chat.is_loading).toBe(false);
    expect(h.chat.error).toBeNull();
    expect(h.chat.messages.at(-1)).toMatchObject({
      content: "half",
      stopped: true,
    });
  });
});
