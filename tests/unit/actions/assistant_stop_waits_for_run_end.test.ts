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

describe("a write the agent makes after Stop", () => {
  const PATH = "notes/a.md";
  const starts = {
    type: "tool_start",
    id: "w1",
    name: "Edit",
    kind: "edit",
    input_summary: "{}",
    paths: [PATH],
    mutating: true,
    locations: [],
  };
  const ends = {
    type: "tool_end",
    id: "w1",
    name: "Edit",
    ok: true,
    paths: [PATH],
    mutating: true,
  };
  const ended_by_backend = { type: "error", message: "aborted" };

  async function send(...payloads: unknown[]) {
    for (const payload of payloads) listeners[0]?.({ payload });
    await settle();
  }

  async function start_agent_turn() {
    const write_note_content = vi.fn(() => Promise.resolve());
    const line = { old_line: 1, new_line: 1 };
    const h = create_assistant_run_harness({
      transport: create_assistant_transport_tauri_adapter(),
      services: {
        git: {
          create_checkpoint: () =>
            Promise.resolve({ status: "created", sha: "anchor" }),
          get_working_diff: () =>
            Promise.resolve({
              additions: 1,
              deletions: 1,
              hunks: [
                {
                  file_path: PATH,
                  header: "@@ -1,1 +1,1 @@",
                  lines: [
                    { ...line, type: "deletion", content: "before\n" },
                    { ...line, type: "addition", content: "after\n" },
                  ],
                },
              ],
            }),
          get_file_at_commit: () => Promise.resolve("before\n"),
        },
        note: {
          write_note_content,
          read_note: () => Promise.resolve({ meta: { mtime_ms: 7 } }),
        },
      },
    });
    h.registry.register({
      id: ACTION_IDS.folder_refresh_tree,
      label: "Refresh",
      execute: () => undefined,
    });
    h.stores.tab = {
      find_tab_by_path: () => null,
      active_tab_id: null,
      conflicted_note_paths: new Map(),
    };
    const { ended } = await h.start_turn("agent job", "agent");
    return { h, ended, write_note_content };
  }

  it.each([
    ["started before it", [starts], [ends]],
    ["started after it", [], [starts, ends]],
  ])(
    "is rolled back and proposed when the write %s",
    async (_case, before, after) => {
      const { h, ended, write_note_content } = await start_agent_turn();
      await send(...before);
      await h.registry.execute(ACTION_IDS.rag_agent_abort);
      await send(...after, ended_by_backend);
      await ended;

      expect(write_note_content).toHaveBeenCalledWith(PATH, "before\n", 7);
      expect(h.proposals.proposals.map((p) => p.target)).toEqual([
        { kind: "note", note_path: PATH },
      ]);
      const record = h.chat.messages.at(-1);
      expect(record?.stopped).toBe(true);
      expect(record?.tool_events?.[0]).toMatchObject({
        name: "Edit",
        ok: true,
      });
      expect(h.runs.all[0]?.status).toBe("aborted");
    },
  );

  it("does not bring late text or a late permission prompt with it", async () => {
    const { h, ended } = await start_agent_turn();
    await send({ type: "text", delta: "half" });
    await h.registry.execute(ACTION_IDS.rag_agent_abort);
    await send(
      { type: "text", delta: " late" },
      {
        type: "permission_request",
        request_id: "p1",
        name: "Edit",
        kind: "edit",
        input_summary: "{}",
        paths: [PATH],
        mutating: true,
        options: [],
      },
      ended_by_backend,
    );
    await ended;

    expect(h.chat.messages.at(-1)).toMatchObject({ content: "half" });
    expect(h.chat.messages.at(-1)?.tool_events ?? []).toEqual([]);
    expect(h.proposals.proposals).toEqual([]);
  });
});
