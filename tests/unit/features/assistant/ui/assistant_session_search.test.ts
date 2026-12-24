/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import {
  to_assistant_session_summary,
  type AssistantSession,
} from "$lib/features/assistant";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  create_chat,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";
import { make_session } from "../../../helpers/assistant_session_fixtures";

type Reader = (vault_id: string, id: string) => Promise<string | null>;

let cleanups: Array<() => void> = [];

function stored(
  id: string,
  title: string,
  changes: Partial<AssistantSession> = {},
) {
  return to_assistant_session_summary(
    make_session({ id, title, kind: "chat", updated_at: 1, ...changes }),
  );
}

async function open_history(
  sessions: ReturnType<typeof stored>[],
  read_text: Reader,
) {
  const chat = create_chat();
  chat.store.hydrate_summaries(sessions, "vault-a");
  const reader = vi.fn(read_text);
  const panel = render_chat_panel(chat, {}, undefined, { read_text: reader });
  cleanups.push(panel.cleanup);
  panel.get("chat-panel-history").click();
  await settle_panel();
  return {
    ...panel,
    reader,
    rows: () =>
      [
        ...panel.target.querySelectorAll<HTMLElement>(
          '[data-testid="assistant-session-row"]',
        ),
      ].map((row) => row.dataset.sessionId),
    async search(query: string) {
      const field = panel.get("assistant-session-search") as HTMLInputElement;
      field.value = query;
      field.dispatchEvent(new Event("input", { bubbles: true }));
      await settle_panel();
      await settle_panel();
    },
  };
}

const TEXTS: Record<string, string> = {
  a: "How do lamps work? They glow.",
  b: "A <b>solar</b> panel makes current.",
};
const read_texts: Reader = (_vault_id, id) =>
  Promise.resolve(TEXTS[id] ?? null);

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

describe("the search in the chat history", () => {
  it("reads no chat until the user types", async () => {
    const list = await open_history([stored("a", "Lamps")], read_texts);
    expect(list.reader).not.toHaveBeenCalled();
    expect(list.rows()).toEqual(["a"]);
  });

  it("finds a chat by its text, and shows that text as plain text", async () => {
    const list = await open_history(
      [stored("a", "One"), stored("b", "Two")],
      read_texts,
    );
    await list.search("SOLAR");

    expect(list.rows()).toEqual(["b"]);
    const excerpt = list.get("assistant-session-excerpt");
    expect(excerpt.textContent).toContain("A <b>solar</b> panel");
    expect(excerpt.querySelector("b")).toBeNull();
    expect(list.reader).toHaveBeenCalledWith("vault-a", "b");
  });

  it("shows a title at once, and that the text search still runs", async () => {
    let answer: (text: string) => void = () => {};
    const list = await open_history(
      [stored("a", "Solar plan"), stored("b", "Two")],
      () => new Promise((resolve) => (answer = resolve)),
    );
    await list.search("solar");

    expect(list.rows()).toEqual(["a"]);
    expect(list.find("assistant-session-searching")).not.toBeNull();

    answer("nothing");
    await settle_panel();
    answer("about solar cells");
    await settle_panel();

    expect(list.rows()).toEqual(["a", "b"]);
    expect(list.find("assistant-session-searching")).toBeNull();
  });

  it("drops the answer of a query that the user has changed", async () => {
    const list = await open_history(
      [stored("a", "One"), stored("b", "Two")],
      read_texts,
    );
    await list.search("lamps");
    await list.search("panel");

    expect(list.rows()).toEqual(["b"]);
    expect(list.reader).toHaveBeenCalledTimes(2);
  });

  it("shows all chats again for an empty field", async () => {
    const list = await open_history(
      [stored("a", "One"), stored("b", "Two")],
      read_texts,
    );
    await list.search("lamps");
    await list.search("");
    expect(list.rows()).toEqual(["a", "b"]);
    expect(list.find("assistant-session-excerpt")).toBeNull();
  });

  it("says when nothing matches, and when a chat could not be read", async () => {
    const list = await open_history(
      [stored("a", "One"), stored("bad", "Two")],
      read_texts,
    );
    await list.search("zebra");

    expect(list.get("assistant-session-empty").textContent).toContain(
      'No chat contains "zebra"',
    );
    expect(list.get("assistant-session-unread").textContent).toContain(
      "1 chat could not be read",
    );
  });

  it("takes the text of a loaded chat from memory", async () => {
    const list = await open_history([stored("a", "One")], read_texts);
    list.chat.add_user_message("question about whales");
    list.chat.store.rename(list.chat.active_id ?? "", "Untitled");
    list.chat.add_user_message("and dolphins");
    await settle_panel();
    if (!list.find("assistant-session-search")) {
      list.get("chat-panel-history").click();
      await settle_panel();
    }
    await list.search("dolphins");

    expect(list.rows()).toEqual([list.chat.active_id]);
    expect(list.reader.mock.calls).toEqual([["vault-a", "a"]]);
  });

  it("keeps the kind filter", async () => {
    const list = await open_history(
      [stored("a", "One"), stored("b", "Two", { kind: "inline" })],
      () => Promise.resolve("shared word"),
    );
    list.target
      .querySelector<HTMLElement>(
        '[data-testid="assistant-session-filter"][data-kind="inline"]',
      )
      ?.click();
    await list.search("shared");
    expect(list.rows()).toEqual(["b"]);
  });
});

it("a row shows which chat waits for the user", async () => {
  const list = await open_history(
    [stored("a", "One"), stored("b", "Two")],
    read_texts,
  );
  list.runs.start(
    "r",
    { kind: "agent", label: "job", origin: { session_id: "b" } } as never,
    1,
  );
  list.runs.set_status("r", "awaiting_permission");
  await settle_panel();

  const states = [
    ...list.target.querySelectorAll(
      '[data-testid="assistant-session-run-state"]',
    ),
  ];
  expect(states.map((state) => state.textContent.trim())).toEqual([
    "needs you",
  ]);
  expect(
    states[0]?.closest<HTMLElement>("[data-session-id]")?.dataset.sessionId,
  ).toBe("b");
});

it("a row that a search found opens its chat", async () => {
  const list = await open_history([stored("b", "Two")], read_texts);
  await list.search("solar");
  list.get("assistant-session-open").click();
  expect(list.execute).toHaveBeenCalledWith(ACTION_IDS.rag_switch_session, "b");
});
