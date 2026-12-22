/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import ChatMessage from "$lib/features/assistant/ui/chat_message.svelte";
import {
  AssistantChatStore,
  AssistantSessionStore,
} from "$lib/features/assistant";
import { ACTION_IDS } from "$lib/app/action_registry/action_ids";
import type { AppContext } from "$lib/app/di/create_app_context";
import { render_with_app_context } from "../../../helpers/render_with_app_context";

let cleanups: Array<() => void> = [];

function chat_with_two_turns() {
  const chat = new AssistantChatStore(new AssistantSessionStore());
  chat.add_user_message("q1");
  const first = chat.add_assistant_message("a1", []);
  chat.add_user_message("q2");
  const last = chat.add_assistant_message("a2", []);
  return { chat, first, last };
}

function render(
  chat: AssistantChatStore,
  message: ReturnType<typeof chat_with_two_turns>["first"],
) {
  const execute = vi.fn().mockResolvedValue(undefined);
  const rendered = render_with_app_context(ChatMessage, {
    app_context: {
      stores: {
        assistant_chat: chat,
        editor: { open_note: null },
        vault: { vault: { path: "/vault/root" } },
      },
      action_registry: { execute },
    } as unknown as Partial<AppContext>,
    props: { message },
  });
  cleanups.push(() => {
    rendered.cleanup();
  });
  const button = (label: string) =>
    rendered.target.querySelector<HTMLButtonElement>(
      `button[aria-label="${label}"]`,
    );
  return {
    execute,
    regenerate: button("Regenerate reply"),
    fork: button("Fork chat from here"),
  };
}

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
});

describe("Regenerate under a reply", () => {
  it("is offered on the last reply", () => {
    const { chat, last } = chat_with_two_turns();
    const { regenerate, execute } = render(chat, last);

    regenerate?.click();

    expect(execute).toHaveBeenCalledWith(ACTION_IDS.rag_regenerate, last.id);
  });

  it("gives way to Fork on an earlier reply", () => {
    const { chat, first } = chat_with_two_turns();
    const { regenerate, fork } = render(chat, first);

    expect(regenerate).toBeNull();
    expect(fork).not.toBeNull();
  });

  it("is not offered while a later question has no reply", () => {
    const { chat, last } = chat_with_two_turns();
    chat.add_user_message("q3");

    expect(render(chat, last).regenerate).toBeNull();
  });
});
