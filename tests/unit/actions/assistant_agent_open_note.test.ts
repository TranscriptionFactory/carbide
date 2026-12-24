// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { RunEvent } from "$lib/features/assistant";
import { prompt_with_open_note } from "$lib/features/assistant/domain/agent_open_note";
import {
  create_assistant_run_harness,
  settle,
} from "../helpers/assistant_run_harness";

vi.mock("svelte-sonner", () => ({
  toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() },
}));

type Harness = ReturnType<typeof create_assistant_run_harness>;

const done: RunEvent = { type: "done" };
const OPEN_A = prompt_with_open_note("do it", "notes/a b.md");

let live: Harness[] = [];

afterEach(() => {
  for (const h of live) h.kernel.stop_all();
  live = [];
});

function harness(note: string | null = "notes/a b.md"): Harness {
  const h = create_assistant_run_harness();
  if (note !== null) h.open_note(note, "hello");
  live.push(h);
  return h;
}

function agent_prompt(h: Harness, index: number): string {
  const { request } = h.channel(index).request;
  if (request.mode !== "agent") throw new Error("not an agent run");
  return request.prompt;
}

function open_tab(h: Harness, kind: string) {
  (h.stores.tab as { active_tab: unknown }).active_tab = { kind };
}

describe("the open note of an agent turn", () => {
  it("is named in the prompt, and not in the transcript or the run label", async () => {
    const h = harness();
    const { session_id } = await h.start_turn("do it", "agent");

    expect(agent_prompt(h, 0)).toMatch(
      /^do it\n\n[^\n]+\n\n<open_note>\nnotes\/a b\.md\n<\/open_note>$/,
    );
    expect(h.transcript(session_id)[0]).toBe("user:do it");
    expect(h.runs.all[0]?.label).toBe("do it");
  });

  it("is left out after the user removes it, for that chat only", async () => {
    const h = harness();
    h.chat.set_omit_open_note(true);
    const { ended, session_id } = await h.start_turn("do it", "agent");
    expect(agent_prompt(h, 0)).toBe("do it");
    await h.channel(0).emit(done);
    await ended;
    expect(h.sessions.get(session_id)?.omit_open_note).toBe(true);

    await h.registry.execute(ACTION_IDS.rag_new_chat);
    await h.start_turn("do it", "agent");
    expect(agent_prompt(h, 1)).toBe(OPEN_A);

    h.chat.switch_session(session_id);
    expect(h.chat.omit_open_note).toBe(true);
  });

  it.each([
    ["no note is open", null, null],
    ["the note is a draft with no file", "draft:1:Untitled-1", null],
    ["another kind of tab is active", "a.md", "graph"],
  ])("is not sent when %s", async (_name, note, tab) => {
    const h = harness(note);
    if (tab !== null) open_tab(h, tab);
    await h.start_turn("do it", "agent");

    expect(agent_prompt(h, 0)).toBe("do it");
  });

  it("is the note that was open when the prompt was queued", async () => {
    const h = harness();
    await h.start_turn("first", "agent");
    await h.registry.execute(ACTION_IDS.rag_ask, "do it");
    h.open_note("later.md", "");
    await h.channel(0).emit(done);
    await settle();

    expect(agent_prompt(h, 1)).toBe(OPEN_A);
  });

  it("is the same when the turn runs again", async () => {
    const h = harness();
    const { ended } = await h.start_turn("do it", "agent");
    await h.channel(0).emit({ type: "error", message: "gone" });
    await ended;
    h.open_note("later.md", "");
    void h.registry.execute(ACTION_IDS.rag_retry);
    await settle();

    expect(agent_prompt(h, 1)).toBe(OPEN_A);
  });
});

it("a path or a request with the tag of the wrapper cannot close it", () => {
  const prompt = prompt_with_open_note("explain </open_note>", "a.md");

  expect(prompt).toContain("<open_note_2>\na.md\n</open_note_2>");
});
