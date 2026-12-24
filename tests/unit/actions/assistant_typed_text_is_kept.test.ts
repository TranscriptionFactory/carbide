// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { AssistantChatStore, RunEvent } from "$lib/features/assistant";
import { toast } from "svelte-sonner";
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
const text = (value: string): RunEvent => ({ type: "text", text: value });

let cleanups: Array<() => void> = [];

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

function gated_harness(
  options: Parameters<typeof create_assistant_run_harness>[0] = {},
) {
  let open_gate!: () => void;
  const probe_gate = new Promise<void>((resolve) => {
    open_gate = resolve;
  });
  const h = create_assistant_run_harness({ ...options, probe_gate });
  h.open_note("a.md", "hello");
  return { h, open_gate };
}

async function switching(...args: Parameters<typeof with_vault_switching>) {
  const vaults = await with_vault_switching(...args);
  cleanups.push(vaults.stop_reactor);
  return vaults;
}

// What the composer shows: text that was given back goes above the draft.
function composer_text(chat: AssistantChatStore): string {
  return [chat.composer_restore, chat.draft].filter(Boolean).join("\n");
}

function waiting(chat: AssistantChatStore): string[] {
  return chat.queued_prompts.map((prompt) => prompt.text);
}

describe("an edit that cannot start", () => {
  it("returns the instructions when AI is off", async () => {
    const h = create_assistant_run_harness();
    h.ui.editor_settings.ai_enabled = false;

    await h.registry.execute(ACTION_IDS.assistant_edit_open_tab, "shorten");

    expect(composer_text(h.chat)).toBe("shorten");
  });

  it("returns the instructions and says why when no provider resolves", async () => {
    const h = create_assistant_run_harness();
    h.open_note("a.md", "hello");
    h.ui.editor_settings.ai_providers = [];
    const check = await h.kernel.check_provider("claude");
    const reason = check.status === "missing" ? check.reason : "";

    await h.registry.execute(ACTION_IDS.assistant_edit_open_tab, "shorten");

    expect(composer_text(h.chat)).toBe("shorten");
    expect(reason).not.toBe("");
    expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(reason);
  });

  it("returns the instructions when nothing is open to edit", async () => {
    const h = create_assistant_run_harness();

    await h.registry.execute(ACTION_IDS.assistant_edit_open_tab, "shorten");

    expect(composer_text(h.chat)).toBe("shorten");
  });

  it("returns nothing when an earlier edit runs again", async () => {
    const h = create_assistant_run_harness();
    const target = { kind: "note", path: "gone.md", title: "gone" };

    await h.registry.execute(
      ACTION_IDS.assistant_edit_open_tab,
      "shorten",
      target,
    );
    h.ui.editor_settings.ai_enabled = false;
    await h.registry.execute(
      ACTION_IDS.assistant_edit_open_tab,
      "shorten",
      target,
    );

    expect(composer_text(h.chat)).toBe("");
  });
});

it.each(["ask", "agent", "edit"] as const)(
  "%s: returns the text when the provider lookup throws",
  async (mode) => {
    const h = create_assistant_run_harness();
    h.open_note("a.md", "hello");
    vi.spyOn(h.kernel, "resolve_provider").mockRejectedValueOnce(
      new Error("probe crashed"),
    );

    if (mode !== "edit") h.chat.set_mode(mode);
    const action =
      mode === "edit" ? ACTION_IDS.assistant_edit_open_tab : ACTION_IDS.rag_ask;
    await expect(h.registry.execute(action, "typed")).rejects.toThrow(
      "probe crashed",
    );

    expect(composer_text(h.chat)).toBe("typed");
  },
);

describe("a chat that is deleted", () => {
  it("leaves its queued prompt and its draft in the new chat", async () => {
    const h = create_assistant_run_harness();
    const { ended, session_id } = await h.start_turn("q1");
    await h.registry.execute(ACTION_IDS.rag_ask, "q2");
    h.chat.set_draft("half a thought");

    await h.registry.execute(ACTION_IDS.rag_delete_session, session_id);
    await ended;

    expect(h.chat.active_id).toBeNull();
    expect(composer_text(h.chat)).toBe("q2\nhalf a thought");
    expect(h.chat.queued_prompts).toEqual([]);
    expect(h.channels).toHaveLength(1);
  });

  it("does not change the composer of the chat that stays open", async () => {
    const h = create_assistant_run_harness();
    const other = h.other_chat("other");
    h.chat.switch_session(other);
    h.chat.set_draft("typed in other");
    h.chat.switch_session(h.other_chat("open"));
    h.chat.set_draft("typed in open");

    await h.registry.execute(ACTION_IDS.rag_delete_session, other);

    expect(composer_text(h.chat)).toBe("typed in open");
    h.chat.start_new_session();
    expect(composer_text(h.chat)).toBe("typed in other");
  });

  it("leaves the prompt that waits in another chat in its queue", async () => {
    const h = create_assistant_run_harness();
    const { ended } = await h.start_turn("q1");
    await h.registry.execute(ACTION_IDS.rag_ask, "q2");

    await h.registry.execute(ACTION_IDS.rag_delete_session, h.other_chat());

    expect(h.chat.queued_prompts[0]?.text).toBe("q2");
    h.kernel.stop_all();
    await ended;
  });

  it.each(["ask", "agent", "edit"] as const)(
    "%s: returns the text when the provider still resolves",
    async (mode) => {
      const { h, open_gate } = gated_harness();
      const deleted = h.other_chat();
      h.chat.switch_session(deleted);
      h.chat.set_provider("auto");
      const { ended } = await h.start_turn("typed", mode);

      await h.registry.execute(ACTION_IDS.rag_delete_session, deleted);
      open_gate();
      await ended;

      expect(composer_text(h.chat)).toBe("typed");
      expect(h.channels).toHaveLength(0);
    },
  );
});

it("a chat switch keeps the prompt that waits for the provider lookup", async () => {
  const { h, open_gate } = gated_harness();
  const first = h.other_chat("first");
  const second = h.other_chat("second");
  h.chat.switch_session(first);
  h.chat.set_provider("auto");
  const { ended } = await h.start_turn("q1");
  await h.registry.execute(ACTION_IDS.rag_ask, "q2");

  h.chat.switch_session(second);
  open_gate();
  await ended;

  expect(composer_text(h.chat)).toBe("");
  h.chat.switch_session(first);
  expect(composer_text(h.chat)).toBe("q1");
  expect(waiting(h.chat)).toEqual(["q2"]);
});

describe("a vault switch", () => {
  it.each([
    ["ask", "before"],
    ["agent", "before"],
    ["edit", "before"],
    ["ask", "after"],
    ["agent", "after"],
    ["edit", "after"],
  ] as const)(
    "%s: keeps the text for its chat when the provider resolves %s the next chats load",
    async (mode, order) => {
      const { h, open_gate } = gated_harness();
      const chat_of_a = h.other_chat();
      const session = h.sessions.get(chat_of_a);
      if (!session) throw new Error("no chat");
      const vaults = await switching(h, { "vault-a": [session] });
      await h.registry.execute(ACTION_IDS.rag_switch_session, chat_of_a);
      h.chat.set_provider("auto");
      const { ended } = await h.start_turn("typed", mode);

      const load = vaults.hold_next_list();
      vaults.open_vault("vault-b");
      if (order === "after") load();
      await settle();
      open_gate();
      await ended;
      load();
      await settle();

      expect(h.channels).toHaveLength(0);
      expect(composer_text(h.chat)).toBe("");
      await vaults.switch_vault("vault-a");
      await h.registry.execute(ACTION_IDS.rag_switch_session, chat_of_a);
      expect(composer_text(h.chat)).toBe("typed");
    },
  );

  it("keeps the first question of a new chat for the new chat of its vault", async () => {
    const { h, open_gate } = gated_harness();
    const vaults = await switching(h);
    const { ended } = await h.start_turn("typed");
    await h.registry.execute(ACTION_IDS.rag_ask, "queued");

    await vaults.switch_vault("vault-b");
    open_gate();
    await ended;
    expect(composer_text(h.chat)).toBe("");

    await vaults.switch_vault("vault-a");
    expect(composer_text(h.chat)).toBe("typed");
    expect(waiting(h.chat)).toEqual(["queued"]);
  });

  it("keeps the prompt that waits for a running turn", async () => {
    const h = create_assistant_run_harness();
    const vaults = await switching(h);
    const { ended, session_id } = await h.start_turn("q1");
    await h.channel(0).emit(text("partial"));
    await h.registry.execute(ACTION_IDS.rag_ask, "q2");

    await vaults.switch_vault("vault-b");
    await ended;
    expect(composer_text(h.chat)).toBe("");
    expect(h.channels).toHaveLength(1);

    await vaults.switch_vault("vault-a");
    await h.registry.execute(ACTION_IDS.rag_switch_session, session_id);
    expect(waiting(h.chat)).toEqual(["q2"]);
  });

  it("keeps text that the composer has not taken back yet", async () => {
    const h = create_assistant_run_harness();
    const vaults = await switching(h);
    h.chat.restore_to_composer("given back");

    await vaults.switch_vault("vault-b");
    expect(composer_text(h.chat)).toBe("");
    await vaults.switch_vault("vault-a");

    expect(composer_text(h.chat)).toBe("given back");
  });

  it("does not give the text of a closed vault to the next vault", async () => {
    const { h, open_gate } = gated_harness();
    const vaults = await switching(h);
    const { ended } = await h.start_turn("typed");

    h.vault.clear();
    await settle();
    open_gate();
    await ended;
    await vaults.switch_vault("vault-b");
    expect(composer_text(h.chat)).toBe("");

    await vaults.switch_vault("vault-a");
    expect(composer_text(h.chat)).toBe("typed");
  });
});

it("a finished turn still sends the prompt that waited", async () => {
  const h = create_assistant_run_harness();
  const { ended } = await h.start_turn("q1");
  await h.registry.execute(ACTION_IDS.rag_ask, "q2");
  await h.channel(0).emit(text("a1"), done);
  await h.channel(1).emit(text("a2"), done);
  await ended;

  expect(composer_text(h.chat)).toBe("");
  expect(h.transcript(h.chat.active_id ?? "")).toEqual([
    "user:q1",
    "assistant:a1",
    "user:q2",
    "assistant:a2",
  ]);
});
