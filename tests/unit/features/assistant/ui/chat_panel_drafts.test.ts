/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import type { AssistantChatStore } from "$lib/features/assistant";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import {
  create_chat,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";

let cleanups: Array<() => void> = [];

function open_panel(chat?: AssistantChatStore) {
  const view = render_chat_panel(chat);
  cleanups.push(view.cleanup);
  return view;
}

function add_chat(chat: AssistantChatStore, title: string): string {
  return chat.store.create({ kind: "chat", title, provider_id: "claude" }).id;
}

beforeEach(stub_match_media);

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  document.body.innerHTML = "";
});

describe("the draft of a chat", () => {
  it("stays with its chat when the user opens another", async () => {
    const chat = create_chat();
    const first = add_chat(chat, "first");
    const second = add_chat(chat, "second");
    chat.switch_session(first);
    const panel = open_panel(chat);
    panel.type("for the first chat");

    chat.switch_session(second);
    await settle_panel();
    expect(panel.composer().value).toBe("");
    panel.type("for the second chat");

    chat.switch_session(first);
    await settle_panel();
    expect(panel.composer().value).toBe("for the first chat");
  });

  it("survives a panel that closes and opens again", () => {
    const chat = create_chat();
    const view = render_chat_panel(chat);
    view.type("half a question");
    view.cleanup();

    expect(open_panel(chat).composer().value).toBe("half a question");
  });

  it("is empty after the question is sent", async () => {
    const chat = create_chat();
    const first = add_chat(chat, "first");
    chat.switch_session(first);
    const panel = open_panel(chat);
    panel.type("send this");

    panel
      .composer()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    chat.start_new_session();
    await settle_panel();
    chat.switch_session(first);
    await settle_panel();

    expect(panel.execute).toHaveBeenCalledWith(ACTION_IDS.rag_ask, "send this");
    expect(panel.composer().value).toBe("");
  });

  it("moves to the session that the first question creates", async () => {
    const chat = create_chat();
    const panel = open_panel(chat);
    panel.type("typed while the provider resolves");

    chat.add_user_message("the first question");
    await settle_panel();
    expect(panel.composer().value).toBe("typed while the provider resolves");

    chat.start_new_session();
    await settle_panel();
    expect(panel.composer().value).toBe("");
  });

  it("does not go to the new chat of another vault, and waits for its own", async () => {
    const chat = create_chat();
    const panel = open_panel(chat);
    panel.type("about vault a");

    chat.store.hydrate_summaries([], "vault-b");
    chat.reset_view_state();
    await settle_panel();
    expect(panel.composer().value).toBe("");

    chat.store.hydrate_summaries([], "vault-a");
    chat.reset_view_state();
    await settle_panel();
    expect(panel.composer().value).toBe("about vault a");
  });

  it("survives the load of the vault's chats when it was typed before it", async () => {
    const chat = create_chat();
    chat.store.hydrate_summaries([]);
    const panel = open_panel(chat);
    panel.type("typed at startup");

    chat.store.hydrate_summaries([], "vault-a");
    chat.reset_view_state();
    await settle_panel();

    expect(panel.composer().value).toBe("typed at startup");
  });

  it("joins the draft that the vault already has when it was typed early", () => {
    const chat = create_chat();
    chat.set_draft("kept from before");
    chat.store.hydrate_summaries([]);
    chat.set_draft("typed early");

    chat.store.hydrate_summaries([], "vault-a");
    chat.reset_view_state();

    expect(chat.draft).toBe("kept from before\ntyped early");
  });

  it("stays with the original chat when the user forks it", async () => {
    const chat = create_chat();
    const asked = chat.add_user_message("q");
    const original = chat.active_id ?? "";
    const panel = open_panel(chat);
    panel.type("for the original");

    chat.fork_session(asked.id);
    await settle_panel();
    expect(panel.composer().value).toBe("");

    chat.switch_session(original);
    await settle_panel();
    expect(panel.composer().value).toBe("for the original");
  });

  it("stays below the text that a stopped turn gives back", async () => {
    const chat = create_chat();
    chat.switch_session(add_chat(chat, "first"));
    const panel = open_panel(chat);
    panel.type("typed since");

    chat.restore_to_composer("the queued prompt");
    await settle_panel();

    expect(panel.composer().value).toBe("the queued prompt\ntyped since");
    expect(chat.composer_restore).toBeNull();
  });

  it("moves to the new chat when its chat is deleted", () => {
    const chat = create_chat();
    const first = add_chat(chat, "first");
    chat.switch_session(first);
    chat.set_draft("still wanted");

    chat.delete_session(first);

    expect(chat.draft).toBe("still wanted");
    chat.active_id = first;
    expect(chat.draft).toBe("");
  });
});
