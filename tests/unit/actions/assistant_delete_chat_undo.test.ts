import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { toast } from "svelte-sonner";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  to_assistant_session_summary,
  type RunEvent,
} from "$lib/features/assistant";
import {
  create_assistant_run_harness,
  settle,
} from "../helpers/assistant_run_harness";
import { make_session } from "../helpers/assistant_session_fixtures";

vi.mock("svelte-sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

type Harness = ReturnType<typeof create_assistant_run_harness>;
type DeleteToast = {
  description?: string;
  action?: { label: string; onClick: () => void };
};

const text = (value: string): RunEvent => ({ type: "text", text: value });
const done: RunEvent = { type: "done", stats: {} };

function delete_toast(): DeleteToast {
  return (vi.mocked(toast.info).mock.calls.at(-1)?.[1] ?? {}) as DeleteToast;
}

async function remove(h: Harness, id: string) {
  await h.registry.execute(ACTION_IDS.rag_delete_session, id);
}

async function undo() {
  const { action } = delete_toast();
  expect(action?.label).toBe("Undo");
  action?.onClick();
  await settle();
}

async function answered_chat(h: Harness, question = "q1") {
  const { ended, session_id } = await h.start_turn(question);
  await h.channel(h.channels.length - 1).emit(text("answer"), done);
  await ended;
  return session_id;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe("Undo of a deleted chat", () => {
  it("brings the chat back with its text and its time, and saves it", async () => {
    const h = create_assistant_run_harness();
    const id = await answered_chat(h);
    const updated_at = h.sessions.get(id)?.updated_at;
    h.save_session.mockClear();

    await remove(h, id);
    expect(h.sessions.get(id)).toBeNull();
    expect(h.session_service.delete_session).toHaveBeenCalledWith(
      "vault-a",
      id,
    );
    await undo();

    expect(h.transcript(id)).toEqual(["user:q1", "assistant:answer"]);
    expect(h.sessions.get(id)?.updated_at).toBe(updated_at);
    expect(h.saves()).toEqual([
      { vault_id: "vault-a", id, transcript: ["user:q1", "assistant:answer"] },
    ]);
  });

  it("opens the chat again when it was open", async () => {
    const h = create_assistant_run_harness();
    const id = await answered_chat(h);
    await remove(h, id);
    expect(h.chat.active_id).toBeNull();
    await undo();
    expect(h.chat.active_id).toBe(id);
  });

  it("leaves the chat that the user opened after the delete", async () => {
    const h = create_assistant_run_harness();
    const id = await answered_chat(h);
    const other = h.other_chat();
    await remove(h, id);
    h.chat.switch_session(other);
    await undo();
    expect(h.chat.active_id).toBe(other);
    expect(h.sessions.get(id)).not.toBeNull();
  });

  it("reads the text of a chat that is not loaded before the delete", async () => {
    const h = create_assistant_run_harness();
    const stored = make_session({
      id: "old",
      kind: "chat",
      messages: [{ id: "m", role: "user", content: "kept", citations: [] }],
    });
    h.sessions.hydrate_summaries(
      [to_assistant_session_summary(stored)],
      "vault-a",
    );
    h.session_service.load_session.mockResolvedValue(stored);

    await remove(h, "old");
    await undo();

    expect(h.saves()).toEqual([
      { vault_id: "vault-a", id: "old", transcript: ["user:kept"] },
    ]);
  });

  it("deletes a chat that cannot be read, and says that there is no Undo", async () => {
    const h = create_assistant_run_harness();
    const stored = make_session({ id: "bad", kind: "chat" });
    h.sessions.hydrate_summaries(
      [to_assistant_session_summary(stored)],
      "vault-a",
    );

    await remove(h, "bad");

    expect(h.sessions.get("bad")).toBeNull();
    expect(h.session_service.delete_session).toHaveBeenCalledOnce();
    expect(delete_toast().action).toBeUndefined();
    expect(delete_toast().description).toContain("no Undo");
  });

  it("keeps what a live turn said, marked as stopped", async () => {
    const h = create_assistant_run_harness();
    const { ended, session_id } = await h.start_turn("q1");
    await h.channel(0).emit(text("half"));

    await remove(h, session_id);
    await ended;
    await undo();

    expect(h.channel(0).request.signal?.aborted).toBe(true);
    expect(h.sessions.get(session_id)?.messages.at(-1)).toMatchObject({
      content: "half",
      stopped: true,
    });
    expect(h.chat.streaming_id).toBeNull();
  });

  it("gives the draft and the queue back", async () => {
    const h = create_assistant_run_harness();
    const { ended, session_id } = await h.start_turn("q1");
    await h.registry.execute(ACTION_IDS.rag_ask, "q2");
    h.chat.set_draft("half a thought");

    await remove(h, session_id);
    await ended;
    expect(h.chat.draft).toBe("q2\nhalf a thought");
    await undo();

    expect(h.chat.active_id).toBe(session_id);
    expect(h.chat.draft).toBe("half a thought");
    expect(h.chat.queued_prompts.map((prompt) => prompt.text)).toEqual(["q2"]);
    h.chat.start_new_session();
    expect(h.chat.draft).toBe("");
  });

  it("leaves unsent text where the user went on with it", async () => {
    const h = create_assistant_run_harness();
    const id = await answered_chat(h);
    h.chat.set_draft("typed");
    await remove(h, id);
    h.chat.set_draft("typed and more");
    await undo();

    h.chat.switch_session(id);
    expect(h.chat.draft).toBe("");
    h.chat.start_new_session();
    expect(h.chat.draft).toBe("typed and more");
  });

  it("goes to the vault of the chat after a vault change", async () => {
    const h = create_assistant_run_harness();
    const id = await answered_chat(h);
    await remove(h, id);
    h.save_session.mockClear();
    h.sessions.hydrate_summaries([], "vault-b");
    h.chat.reset_view_state();
    await undo();

    expect(h.saves().map((save) => [save.vault_id, save.id])).toEqual([
      ["vault-a", id],
    ]);
    expect(h.sessions.sessions).toEqual([]);
    expect(h.chat.active_id).toBeNull();
  });

  it("works for a session that is not a chat", async () => {
    const h = create_assistant_run_harness();
    const { id } = h.sessions.create({
      kind: "inline",
      title: "inline",
      provider_id: "claude",
    });
    await remove(h, id);
    await undo();
    expect(h.sessions.get(id)?.kind).toBe("inline");
    expect(h.chat.active_id).toBeNull();
  });
});
