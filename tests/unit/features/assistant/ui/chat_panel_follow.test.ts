/**
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock(
  "$lib/app/context/app_context.svelte",
  async () => import("../../../helpers/mock_app_context"),
);

import { AssistantProposalStore } from "$lib/features/assistant";
import { make_proposal } from "../../../helpers/assistant_proposal_fixtures";
import { flushSync } from "../../../helpers/svelte_client_runtime";
import {
  create_chat,
  permission_event,
  render_chat_panel,
  settle_panel,
  stub_match_media,
} from "../../../helpers/chat_panel_fixture";

const VIEWPORT = 400;

let content_height = 0;
let resize_callbacks: Set<() => void>;
let cleanups: Array<() => void> = [];

// jsdom has no layout, so the transcript gets the scroll geometry of a browser:
// the position is clamped to the content.
function give_layout(element: HTMLElement) {
  let top = 0;
  const max = () => Math.max(0, content_height - VIEWPORT);
  Object.defineProperties(element, {
    clientHeight: { configurable: true, get: () => VIEWPORT },
    scrollHeight: { configurable: true, get: () => content_height },
    scrollTop: {
      configurable: true,
      get: () => Math.min(top, max()),
      set: (value: number) => {
        top = Math.max(0, Math.min(value, max()));
      },
    },
  });
}

async function open_panel(content = 1000) {
  content_height = content;
  const chat = create_chat();
  chat.add_user_message("first question");
  const session_id = chat.active_id ?? "";
  chat.begin_turn(session_id);
  const message_id = chat.start_streaming(session_id) ?? "";
  const proposals = new AssistantProposalStore();
  const view = render_chat_panel(chat, {}, proposals);
  cleanups.push(view.cleanup);
  const transcript = view.get("chat-transcript");
  give_layout(transcript);
  await settle_panel();
  transcript.scrollTop = content_height;
  transcript.dispatchEvent(new Event("scroll"));
  flushSync();

  return {
    ...view,
    chat,
    session_id,
    message_id,
    transcript,
    proposals,
    async grow(by: number) {
      content_height += by;
      for (const callback of resize_callbacks) callback();
      await settle_panel();
    },
    scroll_to(top: number) {
      transcript.scrollTop = top;
      transcript.dispatchEvent(new Event("scroll"));
      flushSync();
    },
    at_bottom: () =>
      transcript.scrollTop === Math.max(0, content_height - VIEWPORT),
  };
}

beforeEach(() => {
  stub_match_media();
  resize_callbacks = new Set();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      private readonly run: () => void;
      constructor(callback: () => void) {
        this.run = () => {
          callback();
        };
      }
      observe() {
        resize_callbacks.add(this.run);
      }
      unobserve() {}
      disconnect() {
        resize_callbacks.delete(this.run);
      }
    },
  );
});

afterEach(() => {
  for (const cleanup of cleanups) cleanup();
  cleanups = [];
  vi.unstubAllGlobals();
  document.body.innerHTML = "";
});

describe("the transcript follows the answer", () => {
  it("stays at the end while the answer grows", async () => {
    const panel = await open_panel();

    await panel.grow(300);
    await panel.grow(300);

    expect(panel.at_bottom()).toBe(true);
    expect(panel.find("chat-jump-to-latest")).toBeNull();
  });

  it("stays where the user reads back, and offers the way to the end", async () => {
    const panel = await open_panel();

    panel.scroll_to(200);
    await panel.grow(300);

    expect(panel.transcript.scrollTop).toBe(200);
    expect(panel.find("chat-jump-to-latest")).not.toBeNull();
  });

  it("detaches on a scroll of a few pixels while the answer grows", async () => {
    const panel = await open_panel();

    panel.scroll_to(590);
    await panel.grow(40);

    expect(panel.transcript.scrollTop).toBe(590);
  });

  it("does not move a reader when a message arrives from the run", async () => {
    const panel = await open_panel();
    panel.scroll_to(200);

    panel.chat.finish_streaming(panel.session_id);
    panel.chat.add_assistant_message("a second reply", [], panel.session_id);
    await panel.grow(100);

    expect(panel.transcript.scrollTop).toBe(200);
  });

  it("follows again after Jump to latest", async () => {
    const panel = await open_panel();
    panel.scroll_to(200);

    panel.get("chat-jump-to-latest").click();
    await settle_panel();
    expect(panel.at_bottom()).toBe(true);

    await panel.grow(300);
    expect(panel.at_bottom()).toBe(true);
    expect(panel.find("chat-jump-to-latest")).toBeNull();
  });

  it("follows again when the user scrolls back to the end", async () => {
    const panel = await open_panel();
    panel.scroll_to(200);

    panel.scroll_to(590);
    await panel.grow(300);

    expect(panel.at_bottom()).toBe(true);
  });

  it("keeps following when the content gets shorter", async () => {
    const panel = await open_panel();

    await panel.grow(-300);
    panel.transcript.dispatchEvent(new Event("scroll"));
    flushSync();
    await panel.grow(500);

    expect(panel.at_bottom()).toBe(true);
  });

  it("goes to the end when the reader sends a new question", async () => {
    const panel = await open_panel();
    panel.scroll_to(200);

    panel.type("next question");
    panel
      .composer()
      .dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
    await panel.grow(80);

    expect(panel.at_bottom()).toBe(true);
  });

  it("starts at the end of a chat that is opened while another was read back", async () => {
    const panel = await open_panel();
    panel.scroll_to(200);
    const other = panel.chat.store.create({
      kind: "chat",
      title: "other",
      provider_id: "claude",
    });
    panel.chat.store.append_message(other.id, {
      id: "m-other",
      role: "user",
      content: "hi",
      citations: [],
    });

    panel.chat.switch_session(other.id);
    await settle_panel();

    expect(panel.at_bottom()).toBe(true);
  });
});

describe("the proposal cards of the last reply", () => {
  type Panel = Awaited<ReturnType<typeof open_panel>>;

  async function end_turn(panel: Panel) {
    const { chat, session_id, message_id } = panel;
    chat.store.update_message(session_id, message_id, {
      content: "done",
      run_id: "run-1",
    });
    chat.finish_streaming(session_id);
    await settle_panel();
  }

  async function add_card(panel: Panel, height = 500) {
    panel.proposals.add(
      make_proposal({ origin: { session_id: "any", run_id: "run-1" } }),
    );
    // A browser renders the card first, and then reports the new size.
    content_height += height;
    await settle_panel();
    await panel.grow(0);
  }

  it("leave the end of the answer in view", async () => {
    const panel = await open_panel();
    await end_turn(panel);
    const { scrollTop } = panel.transcript;

    await add_card(panel);
    await panel.grow(100);

    expect(panel.find("assistant-proposal-card")).not.toBeNull();
    expect(panel.transcript.scrollTop).toBe(scrollTop);
    expect(panel.find("chat-jump-to-latest")).not.toBeNull();
  });

  it("follow again with the next message of the user, also a queued one", async () => {
    const panel = await open_panel();
    await end_turn(panel);
    await add_card(panel);

    panel.chat.add_user_message("queued question");
    await panel.grow(80);

    expect(panel.at_bottom()).toBe(true);
  });

  it("do not move a reader who reads back when a queued message starts", async () => {
    const panel = await open_panel();
    await end_turn(panel);
    await add_card(panel);
    panel.scroll_to(200);

    panel.chat.add_user_message("queued question");
    await panel.grow(80);

    expect(panel.transcript.scrollTop).toBe(200);
  });

  it("do not offer the way to the end when all fits", async () => {
    const panel = await open_panel(100);
    await end_turn(panel);

    await add_card(panel, 100);

    expect(panel.find("chat-jump-to-latest")).toBeNull();
  });

  it("show the end of a reply that comes together with them", async () => {
    const panel = await open_panel();
    const { chat, session_id, transcript } = panel;
    const before = transcript.scrollTop;
    const rect = vi
      .spyOn(Element.prototype, "getBoundingClientRect")
      .mockImplementation(function (this: Element) {
        const is_end =
          this.getAttribute("data-testid") === "chat-message-turn-end";
        return { bottom: is_end ? VIEWPORT + 60 : VIEWPORT } as DOMRect;
      });

    chat.finish_streaming(session_id);
    chat.add_assistant_message("Proposed 1 change", [], session_id, {
      duration_ms: 2000,
      run_id: "run-1",
    });
    content_height += 600;
    await add_card(panel, 0);
    rect.mockRestore();

    expect(transcript.scrollTop).toBe(before + 60);
  });
});

describe("a prompt that waits", () => {
  it("is named above the composer, with a way to it", async () => {
    const panel = await open_panel();
    panel.chat.store.update_message(panel.session_id, panel.message_id, {
      tool_events: [permission_event("perm-1")],
    });
    await settle_panel();
    const scrolled = vi.fn();
    panel.get("permission-prompt").scrollIntoView = scrolled;

    const row = panel.get("chat-waiting-for-approval");
    expect(row.textContent).toContain("Waiting for your approval");
    row.click();

    await vi.waitFor(() => {
      expect(scrolled).toHaveBeenCalled();
    });
  });

  it("is not named once it is answered", async () => {
    const panel = await open_panel();
    const asked = permission_event("perm-1");
    panel.chat.store.update_message(panel.session_id, panel.message_id, {
      tool_events: [
        {
          ...asked,
          permission: {
            ...asked.permission,
            resolved: { outcome: "selected:allow_once", auto: false },
          },
        },
      ],
    });
    await settle_panel();

    expect(panel.find("chat-waiting-for-approval")).toBeNull();
  });
});
